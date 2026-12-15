import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * Where a task's code is when a journal row is written: one commit per repo, pinned so it lasts.
 *
 * Every row of the journal is a checkpoint (decision, milestone, pivot…), and going back to one
 * needs the code as it was, including what was never committed: agents edit for a long time
 * before they commit, if they do. So the commit holds the worktree's files as they are (tracked
 * and new, .gitignore respected), made through a throwaway index so the worktree, its index and
 * its branch are untouched. It is pinned under refs/jin/checkpoints/<task>/<n> (git would collect
 * it otherwise). When the files did not change since the last checkpoint, that one is reused.
 *
 * Going back to a checkpoint (restore) puts the worktree's files as they were then; the refs go
 * when the task is removed (forget).
 */

const IDENTITY = { GIT_AUTHOR_NAME: "jin", GIT_AUTHOR_EMAIL: "jin@localhost", GIT_COMMITTER_NAME: "jin", GIT_COMMITTER_EMAIL: "jin@localhost" };

async function git(cwd: string, args: string[], env: Record<string, string> = {}, stdin?: string): Promise<string> {
  const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), env: { ...process.env, ...env } });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args[0]}: ${err.trim() || `exit ${code}`}`);
  return out.trim();
}

const refBase = (taskId: string) => `refs/jin/checkpoints/${refPart(taskId)}`;

/** A ref name part from a task id (refs take no spaces, "..", "~", "^", ":" and the like). */
const refPart = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/\.\.+/g, "_");

/** One repo's files as a commit, without touching the worktree: the tree, and a commit on HEAD holding it. */
async function snapshotRepo(dir: string, label: string, previous: string | undefined): Promise<string> {
  const tmp = mkdtempSync(join(tmpdir(), "jin-checkpoint-"));
  try {
    const index = join(tmp, "index");
    // Start from the worktree's own index: git then rehashes only the files that changed.
    const own = await git(dir, ["rev-parse", "--git-path", "index"]);
    const ownPath = isAbsolute(own) ? own : join(dir, own);
    if (existsSync(ownPath)) copyFileSync(ownPath, index);
    const env = { GIT_INDEX_FILE: index };
    await git(dir, ["add", "-A"], env);
    const tree = await git(dir, ["write-tree"], env);
    if (previous && (await git(dir, ["rev-parse", `${previous}^{tree}`]).catch(() => "")) === tree) return previous;
    const head = await git(dir, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "");
    return await git(dir, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `jin checkpoint ${label}`], IDENTITY);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The task's repos as checkpoint `seq`: repo → commit (a repo that fails is left out). */
export async function snapshot(taskId: string, seq: number, dirs: Record<string, string>, previous: Record<string, string> | null): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    Object.entries(dirs).map(async ([repo, dir]) => {
      try {
        const commit = await snapshotRepo(dir, `${taskId} #${seq}`, previous?.[repo]);
        await git(dir, ["update-ref", `${refBase(taskId)}/${seq}`, commit]);
        out[repo] = commit;
      } catch {
        // not a git worktree, or git failed: this row has no checkpoint for the repo
      }
    }),
  );
  return out;
}

/**
 * Put one worktree's files back as they were in `commit` (a checkpoint), after pinning how they
 * are now as `pin` (so nothing is lost). Only the files change: HEAD, the branch and the index
 * stay, so the difference shows as uncommitted changes to commit or keep working on. Files added
 * since the checkpoint are deleted; ignored files are not touched. Returns the pinned commit.
 */
async function restoreRepo(dir: string, commit: string, label: string, pin: string): Promise<string> {
  const before = await snapshotRepo(dir, label, undefined);
  await git(dir, ["update-ref", pin, before]);
  const changes = (await git(dir, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", commit, before])).split("\0").filter(Boolean);
  const write: string[] = [];
  const remove: string[] = [];
  for (let i = 0; i + 1 < changes.length; i += 2) (changes[i] === "A" ? remove : write).push(changes[i + 1]!);
  if (write.length) {
    // The checkpoint's files through a throwaway index: the worktree's own index is not touched.
    const tmp = mkdtempSync(join(tmpdir(), "jin-restore-"));
    try {
      const env = { GIT_INDEX_FILE: join(tmp, "index") };
      await git(dir, ["read-tree", commit], env);
      await git(dir, ["checkout-index", "-f", "-z", "--stdin"], env, write.join("\0") + "\0");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  for (const f of remove) rmSync(join(dir, f), { force: true });
  return before;
}

/**
 * Go back to a checkpoint: each repo of `code` that the task has gets its files as they were
 * (see restoreRepo). How they were just before is pinned as refs/jin/checkpoints/<task>/<seq>-before.
 */
export async function restore(taskId: string, seq: number, dirs: Record<string, string>, code: Record<string, string>): Promise<{ restored: string[]; skipped: string[]; before: Record<string, string> }> {
  const restored: string[] = [];
  const skipped: string[] = [];
  const before: Record<string, string> = {};
  for (const [repo, commit] of Object.entries(code)) {
    const dir = dirs[repo];
    if (!dir) {
      skipped.push(repo);
      continue;
    }
    before[repo] = await restoreRepo(dir, commit, `${taskId} before #${seq}`, `${refBase(taskId)}/${seq}-before`);
    restored.push(repo);
  }
  return { restored, skipped, before };
}

/**
 * A task's checkpoints, to remove once it is: where each repo's refs live (its shared git dir,
 * found while the worktrees still exist), and a function that deletes them. Call it after the
 * worktrees are gone; a repo that fails keeps its refs.
 */
export async function forget(taskId: string, dirs: Record<string, string>): Promise<() => Promise<void>> {
  const found = await Promise.all(
    Object.values(dirs).map(async (dir) => {
      try {
        const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
        const refs = (await git(dir, ["for-each-ref", "--format=%(refname)", `${refBase(taskId)}/`])).split("\n").filter(Boolean);
        return refs.length ? { common, refs } : null;
      } catch {
        return null;
      }
    }),
  );
  return async () => {
    for (const f of found) {
      if (f) await git(f.common, ["update-ref", "--stdin"], {}, f.refs.map((r) => `delete ${r}\n`).join("")).catch(() => {});
    }
  };
}
