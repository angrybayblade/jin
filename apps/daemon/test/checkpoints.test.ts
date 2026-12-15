import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forget, restore, snapshot } from "../src/checkpoints";

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();

test("a checkpoint holds the worktree's files as they are, uncommitted and new ones too, and leaves the worktree alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jin-cp-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start");
  writeFileSync(join(dir, "a.ts"), "one");
  git(dir, "add", "a.ts");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
  writeFileSync(join(dir, "a.ts"), "two"); // changed, not committed
  writeFileSync(join(dir, "new.ts"), "fresh"); // new, never added
  writeFileSync(join(dir, ".gitignore"), "*.log\n");
  writeFileSync(join(dir, "debug.log"), "noise");
  const status = git(dir, "status", "--porcelain");

  const first = await snapshot("PLEN 1", 3, { platform: dir }, null);
  const c = first.platform!;
  expect(git(dir, "show", `${c}:a.ts`)).toBe("two");
  expect(git(dir, "show", `${c}:new.ts`)).toBe("fresh");
  expect(git(dir, "ls-tree", "--name-only", c)).not.toContain("debug.log");
  expect(git(dir, "rev-parse", `${c}^`)).toBe(git(dir, "rev-parse", "HEAD"));
  expect(git(dir, "rev-parse", "refs/jin/checkpoints/PLEN_1/3")).toBe(c);
  // The worktree, its index and its branch are as they were.
  expect(git(dir, "status", "--porcelain")).toBe(status);
  expect(git(dir, "rev-list", "--count", "HEAD")).toBe("2");

  // Nothing changed since: the same commit. Something changed: a new one.
  expect((await snapshot("PLEN 1", 4, { platform: dir }, first)).platform).toBe(c);
  writeFileSync(join(dir, "a.ts"), "three");
  const third = await snapshot("PLEN 1", 5, { platform: dir }, first);
  expect(third.platform).not.toBe(c);
  expect(git(dir, "show", `${third.platform}:a.ts`)).toBe("three");
  // Not a repo: left out, no error.
  expect(await snapshot("PLEN 1", 6, { other: mkdtempSync(join(tmpdir(), "jin-cp-none-")) }, null)).toEqual({});
});

test("going back to a checkpoint puts the files back as they were, pins how they were, and leaves HEAD and the index alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jin-cp-back-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.ts"), "one");
  writeFileSync(join(dir, "gone.ts"), "kept then");
  writeFileSync(join(dir, ".gitignore"), "*.log\n");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
  writeFileSync(join(dir, "a.ts"), "two");
  const cp = await snapshot("T-1", 2, { api: dir }, null);
  // The path that did not work: an edit, a commit, a deleted file, a new file.
  writeFileSync(join(dir, "a.ts"), "three");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", "three");
  rmSync(join(dir, "gone.ts"));
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "lib", "new.ts"), "fresh");
  writeFileSync(join(dir, "debug.log"), "noise");
  const head = git(dir, "rev-parse", "HEAD");
  const index = git(dir, "ls-files", "-s");

  const r = await restore("T-1", 5, { api: dir, sdk: "/nowhere" }, { ...cp, docs: "abc" });
  expect(r.restored).toEqual(["api"]);
  expect(r.skipped).toEqual(["docs"]);
  expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("two");
  expect(readFileSync(join(dir, "gone.ts"), "utf8")).toBe("kept then");
  expect(existsSync(join(dir, "lib", "new.ts"))).toBe(false);
  expect(readFileSync(join(dir, "debug.log"), "utf8")).toBe("noise"); // ignored: not touched
  expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  expect(git(dir, "ls-files", "-s")).toBe(index);
  // How it was just before is pinned, so going back loses nothing.
  const before = git(dir, "rev-parse", "refs/jin/checkpoints/T-1/5-before");
  expect(before).toBe(r.before.api!);
  expect(git(dir, "show", `${before}:lib/new.ts`)).toBe("fresh");
  expect(git(dir, "show", `${before}:a.ts`)).toBe("three");

  // Removing the task: its checkpoints go once the worktree has (found while it is there).
  const wt = join(mkdtempSync(join(tmpdir(), "jin-cp-wt-")), "api");
  git(dir, "worktree", "add", "-q", "-b", "task", wt);
  await snapshot("T-2", 1, { api: wt }, null);
  const drop = await forget("T-1", { api: dir });
  const dropOther = await forget("T-2", { api: wt });
  git(dir, "worktree", "remove", "--force", wt);
  await drop();
  await dropOther();
  expect(git(dir, "for-each-ref", "refs/jin/")).toBe("");
});
