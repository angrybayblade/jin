import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
// Types only: the daemon is deployed to machines without packages/, so nothing of the SDK runs here.
import type { Brief, BriefRequest, Describe, Repo as WireRepo, ReposReply, StartReply, Task as WireTask, TasksReply } from "../../../../../packages/workspace-bridge/src/protocol";
import { jinHome, type WorkspaceConfig } from "../../config";
import { problems } from "../../problems";
import { numberedTaskId } from "../ids";
import { AdapterError, SCRATCH_RULE, type AgentBrief, type BriefTask, type PolicyRules, type ProviderTask, type Repo, type ReviewedPR, type TaskDirs, type TaskKind, type TaskKindSpec, type TaskSpec, type WorkspaceAdapter, type WorkspaceProvider } from "../types";

/**
 * Workspace bridges: kinds of workspace that live outside jin's code. A bridge is a program in
 * $JIN_HOME/bridges/<name> (a file or a link to one) that speaks the protocol in
 * packages/workspace-bridge; a workspace whose config says `adapter: <name>` is served by it.
 *
 * Each bridge is a WorkspaceProvider like the built-in ones (cws, git), so the rest of jin
 * does not know the difference. What a bridge does not say, jin fills in: a plain brief,
 * REV-/EXP- numbering, owners read from its repos.
 *
 * FYI: a bridge runs once per request, so its answers are not instant, but jin reads a
 * workspace's tasks synchronously and often (Tasks.list). The adapter keeps the last list and
 * refreshes it in the background once it is older than STALE_MS, and at once after it makes or
 * removes a task. A task made with the workspace's own tooling shows up within that time.
 */

/** The protocol version this jin speaks (packages/workspace-bridge/src/protocol.ts PROTOCOL; a test keeps them equal). */
export const PROTOCOL = 1;
/** A bridge's exit code for a command it does not have (protocol.ts UNSUPPORTED). */
export const UNSUPPORTED = 64;

/** How long a read (describe, repos, tasks, brief) may take; making or removing a task has no limit. */
const READ_MS = 15_000;
/** How old the list of tasks may be before it is read again. */
const STALE_MS = 5_000;

/** A bridge's name: its file's name, and its kind's id in a workspace's config. */
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A task id that is safe in paths and URLs. */
const TASK_ID = /^[\w.-]{1,80}$/;
const KINDS: readonly TaskKind[] = ["change", "review", "scratch"];

export const bridgesDir = (home = jinHome()) => join(home, "bridges");

/** The bridges installed for this jin, by name. */
export function bridgeNames(home = jinHome()): string[] {
  try {
    return readdirSync(bridgesDir(home))
      .filter((name) => NAME.test(name) && isExecutable(join(bridgesDir(home), name)))
      .sort();
  } catch {
    return [];
  }
}

function isExecutable(file: string): boolean {
  try {
    const s = statSync(file);
    return s.isFile() && (s.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

class Unsupported extends AdapterError {}

const env = (extra: Record<string, string> = {}) => ({ ...process.env, JIN_BRIDGE_PROTOCOL: String(PROTOCOL), FORCE_COLOR: "0", NO_COLOR: "1", ...extra });

/** A finished run's reply: its JSON object, or the error it reports. */
function settle<T>(what: string, status: number | null, stdout: string, stderr: string): T {
  let reply: unknown;
  try {
    reply = stdout.trim() ? JSON.parse(stdout) : {};
  } catch {
    reply = undefined;
  }
  if (status === UNSUPPORTED) throw new Unsupported(`${what}: not supported by the bridge`);
  if (status !== 0) {
    const said = reply && typeof reply === "object" && typeof (reply as { error?: unknown }).error === "string" ? (reply as { error: string }).error : stderr.trim().split("\n").slice(-20).join("\n");
    throw new AdapterError(`${what} failed${status === null ? " (timed out)" : ` (${status})`}: ${said.slice(-2000) || "no message"}`);
  }
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw new AdapterError(`${what} replied with something that is not a JSON object: ${stdout.trim().slice(0, 200)}`);
  return reply as T;
}

/** What a bridge says about itself, read again when its file changes. */
const described = new Map<string, { mtime: number; d: Describe }>();
export function describeBridge(file: string): Describe {
  let mtime = 0;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    return {};
  }
  const hit = described.get(file);
  if (hit && hit.mtime === mtime) return hit.d;
  const r = spawnSync(file, ["describe"], { input: JSON.stringify({ protocol: PROTOCOL }), cwd: homedir(), env: env(), encoding: "utf8", timeout: READ_MS });
  let d: Describe = {};
  try {
    d = settle<Describe>(`${basename(file)} describe`, r.status, r.stdout ?? "", r.stderr ?? "");
  } catch (err) {
    // A bridge without describe is fine (exit 64): it takes the defaults.
    if (!(err instanceof Unsupported)) problems.add(`bridge ${basename(file)}`, err);
  }
  described.set(file, { mtime, d });
  return d;
}

/** The kinds of task a bridge says it runs, the ones jin can use; change only when it says none. */
function taskKindsOf(d: Describe): TaskKindSpec[] {
  const kinds = (Array.isArray(d.taskKinds) ? d.taskKinds : []).filter((k) => k && KINDS.includes(k.id) && typeof k.label === "string");
  return kinds.length ? kinds.map((k) => ({ ...k, autoId: Boolean(k.autoId) })) : [{ id: "change", label: "Change", autoId: false, idHint: "TASK-1" }];
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);

/** The kind of workspace a bridge serves, as jin's other providers are. */
export function bridgeProvider(name: string, home = jinHome()): WorkspaceProvider {
  if (!NAME.test(name)) throw new AdapterError(`"${name}" is not a bridge name (lowercase letters, digits and -)`);
  const file = join(bridgesDir(home), name);
  const d = describeBridge(file);
  return {
    id: name,
    label: typeof d.label === "string" && d.label.trim() ? d.label.trim() : name,
    description: typeof d.description === "string" && d.description.trim() ? d.description.trim() : `a workspace served by the ${name} bridge`,
    taskKinds: taskKindsOf(d),
    ...(typeof d.tracker === "string" ? { defaultTracker: d.tracker } : {}),
    ...(d.taskIdIsIssue ? { taskIdIsIssue: true } : {}),
    // Given by path, as a git workspace is: the bridge says whether a folder is one by listing its repos.
    detectScript: () => "true",
    // POSIX sh, here or over SSH ($ROOT set; $JIN_HOME when jin's folder is not ~/.jin).
    check: `B="\${JIN_HOME:-$HOME/.jin}/bridges/${name}"; [ -x "$B" ] || { echo "no ${name} bridge at $B" >&2; exit 1; }; cd "$ROOT" && printf '{"protocol":${PROTOCOL},"workspace":{"id":"","root":"%s"}}' "$ROOT" | JIN_BRIDGE_PROTOCOL=${PROTOCOL} "$B" repos >/dev/null`,
    defaultId: name,
    idFor: (root) => slugify(basename(root)) || null,
    owners: (root) => {
      try {
        const adapter = new BridgeAdapter(name, file, { id: "", adapter: name, root, github: { owners: [] }, profile: {} }, d);
        return [...new Set(adapter.reposSync().map((r) => r.github?.split("/")[0]).filter((o): o is string => !!o))];
      } catch {
        return [];
      }
    },
    tools: () => [],
    create: (config) => {
      if ((d.protocol ?? 1) > PROTOCOL) throw new AdapterError(`the ${name} bridge speaks protocol ${d.protocol}, newer than this jin's (${PROTOCOL}): update jin`);
      return new BridgeAdapter(name, file, config, d);
    },
  };
}

/** One workspace served by a bridge. */
export class BridgeAdapter implements WorkspaceAdapter {
  private snapshot: { at: number; tasks: ProviderTask[] } | null = null;
  /** Reads of the task list are numbered, so an older one finishing late does not overwrite a newer one. */
  private reads = 0;
  private applied = 0;
  private refreshing = false;
  /** When each task was first seen, for one whose bridge gives no createdAt. */
  private firstSeen = new Map<string, string>();
  private briefs = new Map<string, AgentBrief>();

  constructor(
    readonly name: string,
    private readonly file: string,
    readonly config: WorkspaceConfig,
    private readonly described: Describe,
  ) {}

  private get scope() {
    return `workspace ${this.config.id} (${this.name} bridge)`;
  }

  private request(extra: object = {}) {
    return JSON.stringify({ protocol: PROTOCOL, workspace: { id: this.config.id, root: this.config.root }, ...extra });
  }

  private env() {
    return env({ JIN_WORKSPACE_ID: this.config.id, JIN_WORKSPACE_ROOT: this.config.root });
  }

  /** Run a command; `onOutput` gets its stderr line by line as it comes (a task's setup progress). */
  private async call<T>(command: string, extra: object = {}, opts: { timeoutMs?: number; onOutput?: (line: string) => void } = {}): Promise<T> {
    const proc = Bun.spawn([this.file, command], { cwd: this.config.root, env: this.env(), stdin: new Blob([this.request(extra)]), stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    const timer = opts.timeoutMs ? setTimeout(() => ((timedOut = true), proc.kill()), opts.timeoutMs) : null;
    const tail: string[] = [];
    const pump = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      let buffer = "";
      const emit = (raw: string) => {
        const line = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
        if (!line) return;
        tail.push(line);
        if (tail.length > 200) tail.shift();
        opts.onOutput?.(line);
      };
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split(/\r?\n|\r/);
        buffer = lines.pop() ?? "";
        for (const l of lines) emit(l);
      }
      if (buffer) emit(buffer);
    };
    const [stdout, , code] = await Promise.all([new Response(proc.stdout).text(), pump(proc.stderr), proc.exited]);
    if (timer) clearTimeout(timer);
    return settle<T>(`${this.name} ${command}`, timedOut ? null : code, stdout, tail.join("\n"));
  }

  /** Run a command and wait for it, blocking: only where jin's own interface is synchronous. */
  private callSync<T>(command: string, extra: object = {}): T {
    const r = spawnSync(this.file, [command], { input: this.request(extra), cwd: this.config.root, env: this.env(), encoding: "utf8", timeout: READ_MS });
    return settle<T>(`${this.name} ${command}`, r.error ? null : r.status, r.stdout ?? "", r.stderr ?? "");
  }

  async repos(): Promise<Repo[]> {
    return this.readRepos(await this.call<ReposReply>("repos", {}, { timeoutMs: READ_MS }));
  }

  /** The repos, blocking (for owners, read when the config loads). */
  reposSync(): Repo[] {
    return this.readRepos(this.callSync<ReposReply>("repos"));
  }

  private readRepos(reply: ReposReply): Repo[] {
    const list = Array.isArray(reply.repos) ? reply.repos : [];
    return list
      .filter((r): r is WireRepo => !!r && typeof r.name === "string" && /^[\w.-]+$/.test(r.name) && typeof r.path === "string")
      .map((r) => ({ name: r.name, path: r.path, branch: typeof r.branch === "string" ? r.branch : "main", description: typeof r.description === "string" ? r.description : "", ...(typeof r.github === "string" ? { github: r.github } : {}) }));
  }

  /** The bridge's tasks as jin's: what it leaves out filled in, what jin cannot use left out (and reported). */
  private readTasks(reply: TasksReply): ProviderTask[] {
    const list = Array.isArray(reply.tasks) ? reply.tasks : [];
    const out: ProviderTask[] = [];
    const bad: string[] = [];
    for (const t of list as Partial<WireTask>[]) {
      if (!t || typeof t.id !== "string" || !TASK_ID.test(t.id) || typeof t.root !== "string" || !isAbsolute(t.root)) {
        bad.push(String(t?.id ?? "?"));
        continue;
      }
      const repos = Array.isArray(t.repos) ? t.repos.filter((r): r is string => typeof r === "string") : [];
      const dirs = Object.fromEntries(repos.map((r) => [r, typeof t.dirs?.[r] === "string" ? t.dirs[r]! : join(t.root!, r)]));
      const kind: TaskKind = KINDS.includes(t.kind as TaskKind) ? (t.kind as TaskKind) : "change";
      if (!this.firstSeen.has(t.id)) this.firstSeen.set(t.id, new Date().toISOString());
      const prs = Array.isArray(t.prs) ? t.prs.filter((p): p is ReviewedPR => !!p && typeof p.repo === "string" && typeof p.number === "number") : undefined;
      const issue = t.issue && typeof t.issue.tracker === "string" && typeof t.issue.id === "string" ? { tracker: t.issue.tracker, id: t.issue.id, url: t.issue.url ?? null } : null;
      out.push({
        id: t.id,
        kind,
        type: typeof t.type === "string" ? t.type : kind === "change" ? null : kind,
        slug: typeof t.slug === "string" && t.slug.trim() ? t.slug.trim() : t.id,
        branch: typeof t.branch === "string" ? t.branch : null,
        repos,
        root: t.root,
        dirs,
        createdAt: typeof t.createdAt === "string" && !Number.isNaN(Date.parse(t.createdAt)) ? t.createdAt : this.firstSeen.get(t.id)!,
        ...(prs?.length ? { prs } : {}),
        // Left out (undefined), jin ties it to an issue itself when the kind names tasks after issues.
        ...(issue ? { issue } : {}),
      });
    }
    if (bad.length) problems.add(this.scope, new Error(`left out tasks jin cannot use (each needs an id of letters, digits, . _ - and an absolute root): ${bad.join(", ")}`));
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Read the tasks again; only the newest read is kept. */
  private async readAgain(): Promise<void> {
    const n = ++this.reads;
    const tasks = this.readTasks(await this.call<TasksReply>("tasks", {}, { timeoutMs: READ_MS }));
    if (n > this.applied) {
      this.applied = n;
      this.snapshot = { at: Date.now(), tasks };
    }
  }

  listTasks(): ProviderTask[] {
    if (!this.snapshot) {
      // The first read waits (once per daemon): until then jin would think the workspace has no tasks.
      try {
        this.snapshot = { at: Date.now(), tasks: this.readTasks(this.callSync<TasksReply>("tasks")) };
      } catch (err) {
        problems.add(this.scope, err);
        this.snapshot = { at: Date.now(), tasks: [] };
      }
    } else if (Date.now() - this.snapshot.at > STALE_MS && !this.refreshing) {
      this.refreshing = true;
      void this.readAgain()
        .catch((err) => problems.add(this.scope, err))
        .finally(() => (this.refreshing = false));
    }
    return this.snapshot.tasks;
  }

  async nextTaskId(kind: TaskKind): Promise<string> {
    await this.readAgain().catch(() => {});
    const taken = new Set(this.listTasks().map((t) => t.id));
    return numberedTaskId(kind, (id) => taken.has(id));
  }

  async startTask(spec: TaskSpec, opts: { setup?: boolean; onOutput?: (line: string) => void } = {}): Promise<TaskDirs> {
    const task = { id: spec.id, kind: spec.kind ?? "change", ...(spec.type ? { type: spec.type } : {}), repos: spec.repos, slug: spec.slug, ...(spec.prs ? { prs: spec.prs } : {}) };
    const reply = await this.call<StartReply>("start", { task, setup: opts.setup !== false }, { onOutput: opts.onOutput });
    if (typeof reply.root !== "string" || !isAbsolute(reply.root)) throw new AdapterError(`${this.name} start replied with no absolute root for ${spec.id}`);
    const dirs = Object.fromEntries(spec.repos.map((r) => [r, typeof reply.dirs?.[r] === "string" ? reply.dirs[r]! : join(reply.root, r)]));
    await this.readAgain().catch((err) => problems.add(this.scope, err));
    return { root: reply.root, dirs };
  }

  async removeTask(id: string, opts: { discard?: boolean } = {}): Promise<void> {
    await this.call("remove", { id, discard: Boolean(opts.discard) });
    this.briefs.delete(id);
    await this.readAgain().catch((err) => problems.add(this.scope, err));
  }

  /**
   * The bridge's brief when it has one (asked once per task, then kept), else a plain one.
   * Synchronous because jin's interface is: it is asked when an agent starts in the task.
   */
  agentBrief(task: BriefTask): AgentBrief {
    const plain: AgentBrief = {
      start: task.root ? `You start in the task's folder, ${task.root}${task.repos.length ? `, with a checkout of each of its repos (${task.repos.join(", ")})` : ""}.` : "",
      readable: `The workspace, ${this.config.root}, is readable for reference; make changes only in this task's folder.`,
      ...(task.kind === "scratch" ? { rules: [SCRATCH_RULE] } : {}),
    };
    if (!this.described.commands?.includes("brief")) return plain;
    const key = `${task.id}\n${task.root ?? ""}`;
    const kept = this.briefs.get(key);
    if (kept) return kept;
    try {
      const b = this.callSync<Brief>("brief", { task: { id: task.id, kind: task.kind, ...(task.root ? { root: task.root } : {}), repos: task.repos } } satisfies Omit<BriefRequest, "protocol" | "workspace">);
      const brief: AgentBrief = {
        start: typeof b.start === "string" ? b.start : plain.start,
        ...(typeof b.readable === "string" ? { readable: b.readable } : {}),
        ...(typeof b.setup === "string" ? { setup: b.setup } : {}),
        ...(typeof b.notes === "string" ? { notes: b.notes } : {}),
        rules: [...(task.kind === "scratch" ? [SCRATCH_RULE] : []), ...(Array.isArray(b.rules) ? b.rules.filter((r): r is string => typeof r === "string") : [])],
      };
      this.briefs.set(key, brief);
      return brief;
    } catch (err) {
      problems.add(this.scope, err);
      return plain;
    }
  }

  policy(): PolicyRules {
    return { deny: [], ask: [] };
  }
}

/** The bridges as providers, skipping any named like a built-in kind (the built-in one wins). */
export function bridgeProviders(builtIn: string[], home = jinHome()): WorkspaceProvider[] {
  const names = bridgeNames(home);
  for (const n of names.filter((x) => builtIn.includes(x))) problems.add(`bridge ${n}`, new Error(`not used: ${n} is a kind jin has built in; rename the bridge`));
  return names.filter((n) => !builtIn.includes(n)).map((n) => bridgeProvider(n, home));
}
