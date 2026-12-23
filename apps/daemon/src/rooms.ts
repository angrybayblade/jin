import { problems } from "./problems";
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { UNTRUSTED } from "./chats";
import { now } from "./db";
import type { WorkspaceTool } from "./harness";
import { body, HttpError, json, type Router } from "./http";
import { AGENT_LABEL, type AgentId } from "./agents";
import { type Effort, readChoice } from "./models";
import { forChat, type Approval, type Question, type Session, type SessionEvent, type Sessions, type SessionState } from "./sessions";
import type { Tasks } from "./tasks";
import { MENTION, type Mention } from "./mentions";
import { BRANCH_TOOL, JOURNAL_KINDS, JOURNAL_TOOL, type Journal, type WriteArgs } from "./journal";
import { RECENT_MESSAGES, type RoomRouter } from "./room-router";
import { BACKGROUND_WAIT_MS } from "./harness/hold";
import { GENERAL, renderPosts, type RoomMember, type RoomThread, RoomThreads, tabReader, threadHead, type ThreadView } from "./room-threads";

/**
 * A task's agent room: several agents, each with a role of its own (a profile: its brief, whether
 * it may change the code, its model), and you directing them.
 *
 * - The room holds threads (room-threads.ts): #1 General, and the ones you open, each with what
 *   may and may not be discussed in it. Terminal tabs you add take part too, through jin's tools.
 * - Agents are reactive: one runs only when you @-mention it, in a thread. A message of yours that
 *   names nobody goes to the agents a small model picks (maybe nobody), unless the room's routing
 *   is off; the agents' own messages are never routed.
 * - An agent (or a tab) that @-mentions another asks you to let it take a turn on that message: it
 *   runs once you approve. Every such step asks, so agents never set each other off on their own.
 *   The request is kept on the message (a "invoke" ref), so it outlives a restart of jin.
 * - An agent is handed that thread's messages it has not read, and of the other agents only their
 *   final message, with what that turn did (its hand-off: files changed, docs made or touched,
 *   checks run): never their reasoning or tool calls. The room tools read more on request.
 * - Several mentions in one message run at the same time when they only read; in the order
 *   named once one of them writes code.
 * - Each agent is one Claude session in the task's folder, resumed turn after turn.
 */

export type RoomAccess = "writer" | "read-only";

export interface RoomAgent {
  id: string;
  taskId: string;
  /** What you type after @. */
  handle: string;
  name: string;
  /** The role's instructions. */
  brief: string;
  /** A writer changes the task's worktrees; a read-only agent reads, runs checks and writes docs. */
  access: RoomAccess;
  /** What it runs on (null: the machine's default agent), the model there and its effort (null: their defaults). */
  harness: AgentId | null;
  model: string | null;
  effort: Effort | null;
  color: string;
  sessionId: string | null;
  /** The room's last message it was given. */
  lastSeen: number;
  position: number;
  createdAt: string;
}

export type RoomAgentState = "new" | "queued" | SessionState;

/** An agent as the room shows it: with what its session is doing. */
export interface RoomAgentView extends RoomAgent {
  /** While it works: what it is writing now (for you; the other agents get its final message only). */
  draft: string | null;
  state: RoomAgentState;
  /** Turns waiting behind the one running. */
  queued: number;
  /** While it works: the last thing it did ("Read sessions.ts"). */
  activity: string | null;
  /** jin restarted in the middle of its turn: Continue carries on where it left off. */
  cutOff: boolean;
}

export interface RoomMessage {
  seq: number;
  taskId: string;
  /** The thread it is in (#1 is General). */
  thread: number;
  /** "you", an agent's id, a tab's "tab:<terminal id>", or "room" for a note. */
  author: string;
  authorName: string;
  authorHandle: string | null;
  /** A message is part of the conversation (agents are given it); a note is the room's own remark, for you. */
  kind: "message" | "note";
  text: string;
  /** The agents' handles it names. */
  mentions: string[];
  /** What the turn behind it made or changed: the docs it wrote, suggested edits to or commented on. */
  refs: RoomRef[];
  pinned: boolean;
  at: string;
}

export type RoomRef =
  | {
      kind: "doc";
      id: string;
      title: string;
      /** "created", "suggested an edit", "commented". */
      did: string[];
    }
  /** Files a writer's turn changed in one repo's worktree (the first few named). */
  | { kind: "files"; repo: string; count: number; files: string[] }
  /** A file the user tagged (@file:repo/path), as a task-relative path. */
  | { kind: "file"; path: string }
  /** The checks a turn ran (tests, typecheck, lint, builds), the last few, and whether each passed. */
  | { kind: "ran"; commands: { command: string; ok: boolean }[] }
  /** Who jin's router sent a message that named nobody to (maybe nobody), and why; failed: it could not tell. */
  | { kind: "routed"; agents: string[]; why: string; failed?: boolean }
  /** Agents this agent's (or tab's) message names: they take a turn on it once you approve. */
  | { kind: "invoke"; agents: string[]; state: "pending" | "approved" | "declined" }
  /** A PR, issue or jin task the user tagged (@platform#133, @PLEN-1334), as jin resolved it. */
  | { kind: "mention"; what: Mention["kind"]; label: string; title: string | null; url: string | null; state: string | null };

/** Shell commands that check the work (tests, typechecks, linters, builds): what a turn's hand-off says it ran. */
const CHECK = /\b(test|tests|pytest|jest|vitest|typecheck|tsc|lint|eslint|biome|ruff|mypy|clippy|check|build)\b/;

/**
 * The checks a run ran, from its session's events after `afterSeq`: the last few, each with whether
 * it passed. A check run in the background passes or fails when it settles (task.done), not when its
 * tool call answers "running in the background"; one that never settled is left out.
 */
export function checksRan(events: { seq: number; kind: string; payload: Record<string, unknown> }[], afterSeq: number, limit = 6): { command: string; ok: boolean }[] {
  const started = new Map<string, string>();
  const background = new Set<string>();
  const out: { command: string; ok: boolean }[] = [];
  for (const e of events) {
    if (e.seq <= afterSeq) continue;
    const p = e.payload;
    if (e.kind === "tool.started" && /^(bash|shell)$/i.test(String(p.tool ?? ""))) {
      const input = (p.input ?? {}) as { command?: unknown; run_in_background?: unknown };
      const command = String(input.command ?? "").replace(/\s+/g, " ").trim();
      if (command && CHECK.test(command)) started.set(String(p.id), command.length > 140 ? `${command.slice(0, 139)}…` : command);
      if (input.run_in_background === true) background.add(String(p.id));
    } else if (e.kind === "task.done" && background.has(String(p.toolUseId)) && started.has(String(p.toolUseId))) {
      out.push({ command: started.get(String(p.toolUseId))!, ok: p.status === "completed" });
      started.delete(String(p.toolUseId));
    } else if (e.kind === "tool.result" && started.has(String(p.id)) && !background.has(String(p.id))) {
      out.push({ command: started.get(String(p.id))!, ok: !p.isError });
      started.delete(String(p.id));
    }
  }
  return out.slice(-limit);
}

/**
 * What another participant's turn did, for the agent it is handed to: files changed, docs made or
 * touched, and checks run, so it can read the source instead of trusting the summary.
 */
export function handoff(handle: string | null, refs: RoomRef[]): string {
  const lines: string[] = [];
  for (const r of refs) {
    if (r.kind === "files") lines.push(`- changed in ${r.repo}: ${r.files.join(", ")}${r.count > r.files.length ? ` (and ${r.count - r.files.length} more)` : ""}`);
    else if (r.kind === "doc") lines.push(`- doc ${r.id}${r.title ? ` "${r.title}"` : ""}: ${r.did.join(", ")}`);
    else if (r.kind === "ran") lines.push(`- ran: ${r.commands.map((c) => `\`${c.command}\` (${c.ok ? "passed" : "failed"})`).join("; ")}`);
  }
  return lines.length ? `[What ${handle ? `@${handle}` : "that"}'s turn did (read the files, the diff or the doc yourself before relying on it):\n${lines.join("\n")}]` : "";
}

/** What a message tags besides agents: `@doc:<id>`, `@file:<repo/path>`. */
const TAG = /(^|[\s(])@(doc|file):([^\s]+?)(?=[),.;:!?]*(?:\s|$))/g;
export function tagsIn(text: string): { docs: string[]; files: string[] } {
  const docs = new Set<string>();
  const files = new Set<string>();
  for (const m of text.matchAll(TAG)) (m[2] === "doc" ? docs : files).add(m[3]!);
  return { docs: [...docs], files: [...files] };
}
/** How much of a tagged doc an agent is handed with the message (its doc tools read the rest). */
const DOC_EXCERPT = 4000;

/** An agent's message asking for other agents' turns, waiting on you. */
export interface RoomRequest {
  /** The message that names them. */
  seq: number;
  thread: number;
  author: string;
  authorName: string;
  authorHandle: string | null;
  agents: string[];
  text: string;
  at: string;
}

type DocRef = Extract<RoomRef, { kind: "doc" }>;

/** A worktree's state, to tell what a turn changed: its commit, and each changed file's status, size and time. */
type TreeState = { head: string; files: Map<string, string> };
function treeState(dir: string): TreeState | null {
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  };
  const head = git("rev-parse", "HEAD")?.trim();
  const status = git("status", "--porcelain", "-uall", "-z");
  if (head === undefined || status === null) return null;
  const files = new Map<string, string>();
  for (const entry of status.split("\0")) {
    if (entry.length < 4) continue;
    const path = entry.slice(3);
    let stamp = "gone";
    try {
      const st = statSync(join(dir, path));
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch {
      // deleted
    }
    files.set(path, `${entry.slice(0, 2)}:${stamp}`);
  }
  return { head, files };
}
/** The files that differ between two states of a worktree. */
function changedBetween(dir: string, before: TreeState, after: TreeState): string[] {
  const out = new Set<string>();
  for (const [p, v] of after.files) if (before.files.get(p) !== v) out.add(p);
  for (const p of before.files.keys()) if (!after.files.has(p)) out.add(p);
  if (before.head !== after.head) {
    const r = Bun.spawnSync(["git", "-C", dir, "diff", "--name-only", before.head, after.head], { stdout: "pipe", stderr: "ignore" });
    if (r.exitCode === 0) for (const p of r.stdout.toString().split("\n").filter(Boolean)) out.add(p);
  }
  return [...out].sort();
}

export interface RoomState {
  taskId: string;
  agents: RoomAgentView[];
  /** The terminal tabs you added: they read and post when you ask them, never on a mention. */
  members: RoomMember[];
  /** Every thread, with your unread in each. */
  threads: ThreadView[];
  /** The thread asked for (General unless another was). */
  thread: number;
  /** Its messages after the `after` asked for. */
  messages: RoomMessage[];
  pinned: RoomMessage[];
  lastSeq: number;
  /** Actions an agent waits on you for. */
  approvals: (Pick<Approval, "id" | "action" | "reason" | "createdAt"> & { agentId: string })[];
  /** Turns agents asked other agents for, in any open thread, waiting on you. */
  requests: RoomRequest[];
  /** Questions an agent asked you mid-turn, waiting on your answers. */
  questions: (Pick<Question, "id" | "questions" | "createdAt"> & { agentId: string })[];
  /** Whether a message that names nobody is routed to the agents a small model picks (null: jin has no router here). */
  routing: boolean | null;
  /** The harness and model that pick (null: Claude's small default), and your own rules for who takes what. */
  routingHarness: AgentId | null;
  routingModel: string | null;
  /** Route in fast mode, where the model has one. */
  routingFast: boolean;
  routingRules: string;
}

const COLORS = ["violet", "blue", "amber", "green", "rose", "teal"] as const;

/** The agents a new room starts with. */
export const ROOM_PRESETS: Pick<RoomAgent, "handle" | "name" | "access" | "color" | "brief">[] = [
  {
    handle: "designer",
    name: "Designer",
    access: "read-only",
    color: "violet",
    brief:
      "You own the design. Turn the user's goal into a concrete spec that can be checked: the problem, the approach and the alternatives you rejected (and why), interfaces and data shapes, edge cases, and what is out of scope. Ground it in the code that exists: read it and cite file:line. Write the spec as a doc (create_doc) and revise it with suggestions and comments rather than in long room messages; your reply says what you wrote or changed and what needs the user's decision. You do not write code.",
  },
  {
    handle: "engineer",
    name: "Engineer",
    access: "writer",
    color: "blue",
    brief:
      "You implement. Work from the agreed design (the task's docs, the room) in the task's worktrees: the smallest change that does it, following the repo's own patterns, with tests next to the code. Run the repo's checks before you call it done, and report exactly what you ran and what it said. If the design is wrong or unclear, say so instead of improvising. Do not push or open pull requests unless the user asks.",
  },
  {
    handle: "reviewer",
    name: "Reviewer",
    access: "read-only",
    color: "amber",
    brief:
      "You review, and you are hard to please. Read the actual diff and the code around it (git diff, the files), and the design doc when there is one; run the checks and tests yourself instead of trusting a claim that they pass. Report findings most severe first, each with file:line, what breaks and how to see it; say plainly when something is fine. You do not fix code: describe the fix. On a design doc, comment (comment_doc) or suggest edits.",
  },
];

/** Shell commands that plainly change a worktree (a read-only agent's are refused): git's writing commands, and edits in place. */
const SHELL_WRITE = /(^|[;&|(]\s*)git\s+(-C\s+\S+\s+)?(commit|push|add|rm|mv|checkout|switch|restore|reset|stash|merge|rebase|cherry-pick|revert|apply|am|clean|pull)\b|\b(sed|perl)\s+(-[a-zA-Z]*i|--in-place)\b/;
const HANDLE = /^[a-z][a-z0-9_-]{1,23}$/;
const RESERVED = new Set(["you", "user", "all", "everyone", "jin", "room"]);
/** How many unread messages an agent is handed with its turn; room_unread reads the rest. */
const MAX_DELTA = 40;

/** The harness a choice names: a model given alone is one of Claude's (null: none picked). */
const harnessOf = (c: { harness?: AgentId; model?: string }): AgentId | null => c.harness ?? (c.model ? "claude" : null);

const toAgent = (r: any): RoomAgent => ({
  id: r.id,
  taskId: r.task_id,
  handle: r.handle,
  name: r.name,
  brief: r.brief,
  access: r.access === "writer" ? "writer" : "read-only",
  harness: r.harness ?? null,
  model: r.model ?? null,
  effort: r.effort ?? null,
  color: r.color,
  sessionId: r.session_id ?? null,
  lastSeen: r.last_seen,
  position: r.position,
  createdAt: r.created_at,
});
const toMessage = (r: any): RoomMessage => ({
  seq: r.seq,
  taskId: r.task_id,
  thread: r.thread ?? GENERAL,
  author: r.author,
  authorName: r.author_name,
  authorHandle: r.author_handle ?? null,
  kind: r.kind === "note" ? "note" : "message",
  text: r.text,
  mentions: JSON.parse(r.mentions),
  refs: JSON.parse(r.refs ?? "[]"),
  pinned: Boolean(r.pinned),
  at: r.at,
});

/** The agents a message names, in the order named (@all: every agent, in the roster's order). */
export function mentionsIn(text: string, agents: Pick<RoomAgent, "handle">[]): string[] {
  const known = new Map(agents.map((a) => [a.handle.toLowerCase(), a.handle]));
  const out: string[] = [];
  for (const m of text.matchAll(/(^|[^\w@/.])@([a-z][\w-]*)/gi)) {
    const h = m[2]!.toLowerCase();
    const named = h === "all" || h === "everyone" ? [...known.values()] : known.has(h) ? [known.get(h)!] : [];
    for (const n of named) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** One line for what a tool call does ("Read sessions.ts", "Bash bun test"). */
function activityOf(tool: string, input: Record<string, unknown>): string {
  const name = tool.replace(/^mcp__(workspace|jin)__/, "").replace(/^mcp__/, "");
  const arg = typeof input.file_path === "string" ? basename(input.file_path) : typeof input.command === "string" ? input.command : typeof input.pattern === "string" ? input.pattern : typeof input.docId === "string" ? input.docId : "";
  return `${name} ${String(arg).replace(/\s+/g, " ").slice(0, 70)}`.trim();
}

export interface RoomDeps {
  db: Database;
  sessions: Sessions;
  tasks: Tasks;
  /** jin's doc tools, for every agent (docs are open to all roles; the code has its writers), writing as that agent. */
  docTools: (by: `@${string}`) => WorkspaceTool[];
  /** Attach a doc an agent made to the task. */
  linkDoc?: (taskId: string, docId: string) => void;
  /** A doc the user tagged: its title and text (from the home, where docs live). */
  docInfo?: (id: string) => Promise<{ title: string; body: string } | null>;
  /** PRs, issues and tasks the user tagged, resolved for the message's chips. */
  mentions?: (text: string) => Promise<Mention[]>;
  /** A terminal tab: its task, title and agent (to add it to the room, and to know who posts). */
  terminal?: (id: string) => { taskId: string | null; title: string; agent: string | null } | null;
  /** The task's journal (its memory rows), shared with its terminal tabs: agents write and read it. */
  journal?: Pick<Journal, "write" | "pinned" | "contextText" | "rowText" | "branch">;
  /** Long-term memory of the task's workspace, as text (from the home when there is one). */
  memorySearch?: (taskId: string, query: string) => Promise<string>;
  /** The task's pre-context: what jin picked from long-term memory for it, as text ("" if nothing). */
  preContext?: (taskId: string) => Promise<string>;
  /** Before an agent's first turn: the task's skills, written where its harness loads them. */
  prepare?: (taskId: string) => Promise<void>;
  /** The task's rules and context, as a terminal tab's Claude Code gets them (in the system prompt). */
  taskRules?: (taskId: string) => string;
  /** The task's tools a terminal tab reaches through jin-task: its context, and attaching pull requests. */
  taskTools?: (taskId: string) => WorkspaceTool[];
  /** Picks the agents for a message of yours that names nobody (a small model); absent: nobody runs. */
  route?: RoomRouter;
  /** An agent asked for another's turn: you are told (it waits on you). */
  onRequest?: (taskId: string, r: RoomRequest) => void;
  /** What an agent that picked no harness runs on: this machine's default agent. */
  defaultHarness?: () => AgentId;
}

export class Rooms {
  private db: Database;
  readonly threads: RoomThreads;
  /** Per agent: its turns, one after another. */
  private tails = new Map<string, Promise<boolean>>();
  private queued = new Map<string, number>();
  /** Per task: its writers, one at a time in the worktrees. */
  private writers = new Map<string, Promise<unknown>>();
  /** Per session: who waits for its run to end. */
  private waiting = new Map<string, () => void>();
  /** Per running session: the text it is writing now. */
  private live = new Map<string, { text: string; done: boolean }>();
  /** Per agent: what its running turn has made or changed so far. */
  private turnRefs = new Map<string, RoomRef[]>();
  /** Per agent: the thread its running turn answers in (a note steering it is said there). */
  private turnThread = new Map<string, number>();
  /** Agents whose turn the last restart cut off, until they take another. */
  private cutOff = new Set<string>();

  constructor(private deps: RoomDeps) {
    this.db = deps.db;
    this.threads = new RoomThreads(deps.db);
    // jin restarted: a turn that was running was cut off, and turns waiting behind it are gone.
    // Each such agent's room says so, in the thread it was answering in; Continue carries on.
    for (const r of this.db.query("select * from room_agents where session_id is not null").all() as { turn_thread: number | null }[]) {
      const a = toAgent(r);
      if (!deps.sessions.cutOff.has(a.sessionId!)) continue;
      this.cutOff.add(a.id);
      const thread = r.turn_thread ?? GENERAL;
      this.turnThread.set(a.id, thread);
      try {
        this.note(a.taskId, `@${a.handle} was cut off when jin restarted, in the middle of its turn. Continue (on @${a.handle}) carries on where it left off; it keeps its history. Anything you had queued for it did not run.`, thread);
      } catch (err) {
        problems.add(`saying @${a.handle} was cut off`, err);
      }
    }
    deps.sessions.onEvent((e) => {
      // An agent asks you mid-turn: said in its turn's thread, where you look (you answer above the composer).
      if (e.kind === "question.asked") {
        const a = this.bySession(e.sessionId);
        const qs = ((e.payload as { questions?: { question: string }[] }).questions ?? []).map((q) => q.question);
        if (a && qs.length) this.note(a.taskId, `@${a.handle} asks you: ${qs.join(" · ").slice(0, 400)}`, this.turnThread.get(a.id) ?? GENERAL);
      }
      if (e.kind === "session.idle" || e.kind === "session.failed") {
        this.live.delete(e.sessionId);
        this.waiting.get(e.sessionId)?.();
      }
      // A finished piece of text replaces what was streamed of it; a tool call ends it.
      else if (this.live.has(e.sessionId) && e.kind === "message") this.live.set(e.sessionId, { text: String(e.payload.text ?? ""), done: true });
    });
    deps.sessions.onLive((sessionId, kind, payload) => {
      const l = this.live.get(sessionId);
      if (!l || kind !== "message.delta") return;
      // Text after a finished piece starts the next one.
      const text = (l.done ? "" : l.text) + String(payload.text ?? "");
      this.live.set(sessionId, { text: text.length > 6000 ? text.slice(-6000) : text, done: false });
    });
  }

  // ---------------------------------------------------------------- agents

  /** The room exists once looked at: with the usual three agents. */
  private ensure(taskId: string) {
    this.deps.tasks.get(taskId);
    if (this.db.query("select 1 from rooms where task_id = ?").get(taskId)) return;
    this.db.transaction(() => {
      this.db.query("insert into rooms (task_id, created_at) values (?, ?)").run(taskId, now());
      this.threads.ensureGeneral(taskId);
      ROOM_PRESETS.forEach((p, i) => this.insertAgent(taskId, { ...p, harness: null, model: null, effort: null }, i));
    })();
  }

  private insertAgent(taskId: string, a: Pick<RoomAgent, "handle" | "name" | "brief" | "access" | "color" | "harness" | "model" | "effort">, position: number): string {
    const id = randomUUID();
    this.db
      .query("insert into room_agents (id, task_id, handle, name, brief, access, harness, model, effort, color, position, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, taskId, a.handle, a.name, a.brief, a.access, a.harness, a.model, a.effort, a.color, position, now());
    return id;
  }

  agents(taskId: string): RoomAgent[] {
    return this.db.query("select * from room_agents where task_id = ? order by position, created_at").all(taskId).map(toAgent);
  }

  private find(id: string): RoomAgent | null {
    const r = this.db.query("select * from room_agents where id = ?").get(id);
    return r ? toAgent(r) : null;
  }

  private agent(taskId: string, id: string): RoomAgent {
    const a = this.find(id);
    if (!a || a.taskId !== taskId) throw new HttpError(404, `no such agent in ${taskId}'s room`);
    return a;
  }

  /** The task's worktrees (one per repo), when they are there. */
  private dirsOf(taskId: string): Record<string, string> {
    try {
      return Object.fromEntries(Object.entries(this.deps.tasks.get(taskId).dirs ?? {}).filter(([, dir]) => existsSync(dir)));
    } catch {
      return {};
    }
  }

  private bySession(sessionId: string): RoomAgent | null {
    const r = this.db.query("select * from room_agents where session_id = ?").get(sessionId);
    return r ? toAgent(r) : null;
  }

  private session(a: RoomAgent): Session | null {
    if (!a.sessionId) return null;
    try {
      return this.deps.sessions.get(a.sessionId);
    } catch {
      return null;
    }
  }

  private view(a: RoomAgent): RoomAgentView {
    const s = this.session(a);
    const queued = this.queued.get(a.id) ?? 0;
    const busy = s?.state === "running" || s?.state === "waiting_approval";
    let activity: string | null = null;
    if (s && busy) {
      const last = this.db.query("select kind, payload from events where session_id = ? and kind in ('tool.started', 'message', 'prompt', 'background.waiting', 'question.asked', 'question.answered') order by seq desc limit 1").get(s.id) as { kind: string; payload: string } | null;
      const p = last ? (JSON.parse(last.payload) as { tool?: string; input?: Record<string, unknown>; tasks?: { description: string }[] }) : null;
      activity =
        last?.kind === "question.asked"
          ? "asking you"
          : last?.kind === "background.waiting" && p?.tasks?.length
          ? `waiting on ${p.tasks[0]!.description.slice(0, 60)}${p.tasks.length > 1 ? ` (+${p.tasks.length - 1} more)` : ""}`
          : last?.kind === "tool.started" && p?.tool
            ? activityOf(p.tool, p.input ?? {})
            : last?.kind === "message"
              ? "writing"
              : "thinking";
    }
    return { ...a, state: busy ? s!.state : queued > 0 ? "queued" : (s?.state ?? "new"), queued, activity, draft: (busy && s ? this.live.get(s.id)?.text : null) || null, cutOff: this.cutOff.has(a.id) && !busy && !queued };
  }

  private checkProfile(taskId: string, p: Partial<RoomAgent>, self?: string) {
    if (p.handle !== undefined) {
      if (!HANDLE.test(p.handle) || RESERVED.has(p.handle)) throw new HttpError(400, "a handle is 2 to 24 lowercase letters, digits, - or _, starting with a letter (and not you, all or jin)");
      if (this.agents(taskId).some((a) => a.handle === p.handle && a.id !== self)) throw new HttpError(409, `@${p.handle} is already in this room`);
    }
    if (p.name !== undefined && !p.name.trim()) throw new HttpError(400, "a name is required");
    if (p.brief !== undefined && !p.brief.trim()) throw new HttpError(400, "say what this agent's role is");
    if (p.access !== undefined && p.access !== "writer" && p.access !== "read-only") throw new HttpError(400, "access is writer or read-only");
  }

  addAgent(taskId: string, p: { handle?: string; name?: string; brief?: string; access?: RoomAccess; harness?: string; model?: string; effort?: string; color?: string }): RoomAgentView {
    this.ensure(taskId);
    const handle = (p.handle ?? "").trim().toLowerCase().replace(/^@/, "");
    const profile = { handle, name: p.name?.trim() || handle, brief: p.brief ?? "", access: p.access ?? ("read-only" as RoomAccess) };
    this.checkProfile(taskId, profile);
    const choice = readChoice(p);
    const all = this.agents(taskId);
    const color = (COLORS as readonly string[]).includes(p.color ?? "") ? p.color! : (COLORS.find((c) => !all.some((a) => a.color === c)) ?? COLORS[all.length % COLORS.length]!);
    const id = this.insertAgent(taskId, { ...profile, color, harness: harnessOf(choice), model: choice.model ?? null, effort: choice.effort ?? null }, (all.at(-1)?.position ?? -1) + 1);
    return this.view(this.find(id)!);
  }

  updateAgent(taskId: string, id: string, p: { handle?: string; name?: string; brief?: string; access?: RoomAccess; harness?: string | null; model?: string | null; effort?: string | null; color?: string }): RoomAgentView {
    const a = this.agent(taskId, id);
    const handle = p.handle === undefined ? undefined : p.handle.trim().toLowerCase().replace(/^@/, "");
    this.checkProfile(taskId, { ...p, handle } as Partial<RoomAgent>, id);
    // "" or null: back to the machine's default agent, its default model, the model's default effort.
    const choice = readChoice(p);
    const next = {
      handle: handle ?? a.handle,
      name: p.name?.trim() ?? a.name,
      brief: p.brief ?? a.brief,
      access: p.access ?? a.access,
      harness: p.harness === undefined && p.model === undefined ? a.harness : harnessOf(choice),
      model: p.model === undefined ? a.model : (choice.model ?? null),
      effort: p.effort === undefined ? a.effort : (choice.effort ?? null),
      color: p.color && (COLORS as readonly string[]).includes(p.color) ? p.color : a.color,
    };
    // A session stays on the harness it started on: moved to another, the agent begins a new one.
    const on = this.session(a)?.harness;
    const to = next.harness ?? this.deps.defaultHarness?.() ?? "claude";
    const moved = next.harness !== a.harness && on !== undefined && on !== to;
    if (moved && this.busy(a)) throw new HttpError(409, `@${a.handle} is working; stop it first, then move it to ${AGENT_LABEL[to]}`);
    this.db.query("update room_agents set handle = ?, name = ?, brief = ?, access = ?, harness = ?, model = ?, effort = ?, color = ? where id = ?").run(next.handle, next.name, next.brief, next.access, next.harness, next.model, next.effort, next.color, id);
    if (moved) {
      this.retire(a);
      this.db.query("update room_agents set session_id = null, last_seen = 0 where id = ?").run(id);
      this.note(taskId, `@${next.handle} now runs on ${AGENT_LABEL[to]}: its next turn begins a new session.`);
    }
    return this.view(this.find(id)!);
  }

  private busy(a: RoomAgent): boolean {
    const s = this.session(a)?.state;
    return s === "running" || s === "waiting_approval" || (this.queued.get(a.id) ?? 0) > 0;
  }

  private retire(a: RoomAgent) {
    if (!a.sessionId) return;
    try {
      this.deps.sessions.update(a.sessionId, { archived: true });
    } catch {
      // already gone
    }
  }

  removeAgent(taskId: string, id: string) {
    const a = this.agent(taskId, id);
    if (this.busy(a)) throw new HttpError(409, `@${a.handle} is working; stop it first`);
    this.retire(a);
    this.db.query("delete from room_agents where id = ?").run(id);
  }

  /** Start an agent over: a new session with none of its own history (it is handed the room's recent messages again). */
  fresh(taskId: string, id: string): RoomAgentView {
    const a = this.agent(taskId, id);
    if (this.busy(a)) throw new HttpError(409, `@${a.handle} is working; stop it first`);
    this.retire(a);
    this.db.query("update room_agents set session_id = null, last_seen = 0 where id = ?").run(id);
    this.note(taskId, `@${a.handle} starts fresh: its next turn begins a new session.`);
    return this.view(this.find(id)!);
  }

  /** Carry on a turn jin's restart cut off: in the thread it was answering in, told it was cut off. */
  continue(taskId: string, id: string): RoomAgentView {
    const a = this.agent(taskId, id);
    if (this.busy(a)) throw new HttpError(409, `@${a.handle} is working already`);
    if (!this.cutOff.has(a.id)) throw new HttpError(409, `@${a.handle} has no turn to carry on: mention it instead`);
    const thread = this.turnThread.get(a.id) ?? GENERAL;
    this.open(taskId, thread);
    this.queued.set(a.id, (this.queued.get(a.id) ?? 0) + 1);
    const next = (this.tails.get(a.id) ?? Promise.resolve(true))
      .then(() => {
        this.queued.set(a.id, Math.max(0, (this.queued.get(a.id) ?? 1) - 1));
        return a.access === "writer" ? this.exclusive(taskId, () => this.run(a.id, thread, true)) : this.run(a.id, thread, true);
      })
      .catch((err) => {
        problems.add(`room ${taskId}: @${a.handle}'s carried-on turn`, err);
        this.note(taskId, `@${a.handle}'s turn hit a problem in jin: ${err instanceof Error ? err.message : String(err)}`, thread);
        return false;
      });
    this.tails.set(a.id, next);
    return this.view(this.find(id)!);
  }

  stop(taskId: string, id: string): RoomAgentView {
    const a = this.agent(taskId, id);
    if (a.sessionId) this.deps.sessions.stop(a.sessionId);
    return this.view(this.find(id)!);
  }

  /**
   * Steer a working agent, as you would type into its terminal while it works: the note goes into its
   * running turn (it takes it at its next step), and is said in that turn's thread for the others.
   * Its agent cannot take one mid-turn (or the turn just ended): the note waits for its next turn.
   * With redirect, the turn stops first and the note starts the next one.
   */
  async steer(taskId: string, id: string, text: string, redirect = false): Promise<{ how: "steered" | "queued" | "redirected"; message: RoomMessage }> {
    const a = this.agent(taskId, id);
    const note = text?.trim();
    if (!note) throw new HttpError(400, "a note needs words");
    const s = this.session(a);
    const working = s?.state === "running" || s?.state === "waiting_approval";
    const thread = this.turnThread.get(a.id) ?? GENERAL;
    if (!working || !a.sessionId) return { how: "queued", message: this.post(taskId, `@${a.handle} ${note}`, thread) };
    if (redirect) {
      this.deps.sessions.stop(a.sessionId);
      return { how: "redirected", message: this.post(taskId, `@${a.handle} ${note}`, thread) };
    }
    if (!(await this.deps.sessions.steer(a.sessionId, note))) return { how: "queued", message: this.post(taskId, `@${a.handle} ${note}`, thread) };
    // Said in the thread, without running anyone; the agent has it already, so it is not handed it again.
    const message = this.add(taskId, { id: "you", name: "You", handle: null }, "message", `(to @${a.handle}, while it works) ${note}`, [], [], thread);
    this.threads.markRead(a.id, [message.seq]);
    return { how: "steered", message };
  }

  /** Answer a question an agent of this room asked you mid-turn. */
  answer(taskId: string, questionId: string, answers: Record<string, string>): Question {
    const sessions = new Set(this.agents(taskId).map((a) => a.sessionId));
    const q = this.deps.sessions.questions().find((x) => x.id === questionId);
    if (!q || !sessions.has(q.sessionId)) throw new HttpError(404, "no such question waiting in this room");
    return this.deps.sessions.answer(questionId, answers);
  }

  /** What an agent's session recorded (its own steps: for you, never for the other agents). */
  agentEvents(taskId: string, id: string, after = 0): SessionEvent[] {
    const a = this.agent(taskId, id);
    return a.sessionId && this.session(a) ? this.deps.sessions.events(a.sessionId, after) : [];
  }

  // ---------------------------------------------------------------- messages

  private add(taskId: string, author: { id: string; name: string; handle: string | null }, kind: "message" | "note", text: string, mentions: string[] = [], refs: RoomRef[] = [], thread = GENERAL): RoomMessage {
    const r = this.db
      .query("insert into room_messages (task_id, thread, author, author_name, author_handle, kind, text, mentions, refs, at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *")
      .get(taskId, thread, author.id, author.name, author.handle, kind, text, JSON.stringify(mentions), JSON.stringify(refs), now());
    return toMessage(r);
  }

  private note(taskId: string, text: string, thread = GENERAL): RoomMessage {
    return this.add(taskId, { id: "room", name: "room", handle: null }, "note", text, [], [], thread);
  }

  /** Every handle in the room, agents' and tabs' (a mention of a tab marks the post for it; only agents run). */
  private handles(taskId: string): { handle: string }[] {
    return [...this.agents(taskId), ...this.threads.members(taskId)];
  }

  /** A thread that takes posts: there, and open. */
  private open(taskId: string, no: number): RoomThread {
    const t = this.threads.get(taskId, no);
    if (t.closedAt) throw new HttpError(409, `#${t.no} ${t.title} is closed: it takes no new posts`);
    return t;
  }

  private lastSeq(taskId: string): number {
    return (this.db.query("select coalesce(max(seq), 0) as n from room_messages where task_id = ?").get(taskId) as { n: number }).n;
  }

  state(taskId: string, after = 0, thread = GENERAL): RoomState {
    this.ensure(taskId);
    this.threads.ensureGeneral(taskId);
    this.threads.get(taskId, thread);
    const agents = this.agents(taskId);
    const bySession = new Map(agents.filter((a) => a.sessionId).map((a) => [a.sessionId!, a.id]));
    return {
      taskId,
      agents: agents.map((a) => this.view(a)),
      members: this.threads.members(taskId),
      threads: this.threads.list(taskId, "you"),
      thread,
      messages: this.db.query("select * from (select * from room_messages where task_id = ? and thread = ? and seq > ? order by seq desc limit 500) order by seq").all(taskId, thread, after).map(toMessage),
      pinned: this.db.query("select * from room_messages where task_id = ? and thread = ? and pinned = 1 order by seq").all(taskId, thread).map(toMessage),
      lastSeq: this.lastSeq(taskId),
      approvals: bySession.size
        ? this.deps.sessions
            .approvals("pending")
            .filter((p) => bySession.has(p.sessionId))
            .map((p) => ({ id: p.id, action: p.action, reason: p.reason, createdAt: p.createdAt, agentId: bySession.get(p.sessionId)! }))
        : [],
      requests: this.requests(taskId),
      questions: this.deps.sessions
        .questions()
        .filter((q) => bySession.has(q.sessionId))
        .map((q) => ({ id: q.id, questions: q.questions, createdAt: q.createdAt, agentId: bySession.get(q.sessionId)! })),
      ...this.routing(taskId),
    };
  }

  /** For the task's Room tab: whether agents work or wait on you, and the last message (to mark it unread). */
  status(taskId: string): { working: number; waiting: number; lastSeq: number; name: string | null } {
    const row = this.db.query("select name from rooms where task_id = ?").get(taskId) as { name: string | null } | null;
    if (!row) return { working: 0, waiting: 0, lastSeq: 0, name: null };
    const views = this.agents(taskId).map((a) => this.view(a));
    const lastSeq = (this.db.query("select coalesce(max(seq), 0) as n from room_messages where task_id = ? and kind = 'message'").get(taskId) as { n: number }).n;
    return { working: views.filter((a) => a.state === "running" || a.state === "queued").length, waiting: views.filter((a) => a.state === "waiting_approval").length + this.requests(taskId).length, lastSeq, name: row.name };
  }

  /** The room's agents mid-turn (running, queued or waiting on an approval), as @handles. */
  working(taskId: string): string[] {
    return this.agents(taskId)
      .map((a) => this.view(a))
      .filter((a) => a.state === "running" || a.state === "queued" || a.state === "waiting_approval")
      .map((a) => `@${a.handle}`);
  }

  /** Name the room (its tab's title); an empty name goes back to "Room". */
  rename(taskId: string, name: string) {
    const n = name.trim().slice(0, 80);
    this.ensure(taskId);
    this.db.query("update rooms set name = ? where task_id = ?").run(n || null, taskId);
    return this.status(taskId);
  }

  private routing(taskId: string): Pick<RoomState, "routing" | "routingHarness" | "routingModel" | "routingFast" | "routingRules"> {
    const r = this.db.query("select routing, routing_harness, routing_model, routing_fast, routing_rules from rooms where task_id = ?").get(taskId) as { routing: number; routing_harness: AgentId | null; routing_model: string | null; routing_fast: number; routing_rules: string } | null;
    return { routing: this.deps.route ? Boolean(r?.routing) : null, routingHarness: r?.routing_harness ?? null, routingModel: r?.routing_model ?? null, routingFast: Boolean(r?.routing_fast ?? 1), routingRules: r?.routing_rules ?? "" };
  }

  /** How the room routes; what is not given stays. Off, a message that names nobody runs nobody. */
  setRouting(taskId: string, p: { on?: boolean; harness?: string | null; model?: string | null; fast?: boolean; rules?: string }) {
    this.ensure(taskId);
    const choice = readChoice(p);
    if (p.on !== undefined) this.db.query("update rooms set routing = ? where task_id = ?").run(p.on ? 1 : 0, taskId);
    if (p.harness !== undefined || p.model !== undefined) this.db.query("update rooms set routing_harness = ?, routing_model = ? where task_id = ?").run(harnessOf(choice), choice.model ?? null, taskId);
    if (p.fast !== undefined) this.db.query("update rooms set routing_fast = ? where task_id = ?").run(p.fast ? 1 : 0, taskId);
    if (p.rules !== undefined) this.db.query("update rooms set routing_rules = ? where task_id = ?").run(p.rules.trim().slice(0, 2000), taskId);
    return this.routing(taskId);
  }

  /** Start the room over: its messages go, and every agent begins a new session. The agents (their profiles) stay. */
  clear(taskId: string) {
    this.ensure(taskId);
    const agents = this.agents(taskId);
    const working = agents.filter((a) => this.busy(a));
    if (working.length) throw new HttpError(409, `${working.map((a) => `@${a.handle}`).join(", ")} ${working.length === 1 ? "is" : "are"} working; stop ${working.length === 1 ? "it" : "them"} first`);
    for (const a of agents) this.retire(a);
    this.db.query("update room_agents set session_id = null, last_seen = 0 where task_id = ?").run(taskId);
    // Its threads go too (General stays, empty); its tabs stay in it.
    this.db.query("delete from room_reads where seq in (select seq from room_messages where task_id = ?)").run(taskId);
    this.db.query("delete from room_messages where task_id = ?").run(taskId);
    this.db.query("delete from room_threads where task_id = ? and no != ?").run(taskId, GENERAL);
  }

  pin(taskId: string, seq: number, pinned: boolean): RoomMessage {
    const r = this.db.query("update room_messages set pinned = ? where task_id = ? and seq = ? returning *").get(pinned ? 1 : 0, taskId, seq);
    if (!r) throw new HttpError(404, "no such message");
    return toMessage(r);
  }

  /** An approval one of this room's agents waits on. */
  decide(taskId: string, approvalId: string, decision: "approve" | "reject") {
    const sessions = new Set(this.agents(taskId).map((a) => a.sessionId));
    const p = this.deps.sessions.approvals("pending").find((x) => x.id === approvalId);
    if (!p || !sessions.has(p.sessionId)) throw new HttpError(404, "no such approval waiting in this room");
    return this.deps.sessions.decide(approvalId, decision);
  }

  /** A message by an agent or a tab: the agents it names are asked for (each takes a turn on it once you approve); a tab it names is only marked. */
  private addBy(taskId: string, author: { id: string; name: string; handle: string }, text: string, refs: RoomRef[], thread: number): RoomMessage {
    const named = mentionsIn(text, this.handles(taskId)).filter((h) => h !== author.handle);
    const agents = this.agents(taskId);
    const wanted = named.filter((h) => agents.some((a) => a.handle === h));
    const msg = this.add(taskId, author, "message", text, named, wanted.length ? [...refs, { kind: "invoke", agents: wanted, state: "pending" }] : refs, thread);
    const request = wanted.length ? this.requests(taskId).find((r) => r.seq === msg.seq) : undefined;
    if (request) this.deps.onRequest?.(taskId, request);
    return msg;
  }

  /** Turns agents asked for that wait on you, oldest first: in open threads, for agents still in the room. */
  private requests(taskId: string): RoomRequest[] {
    const here = new Set(this.agents(taskId).map((a) => a.handle));
    return (
      this.db
        .query(`select m.* from room_messages m join room_threads t on t.task_id = m.task_id and t.no = m.thread where m.task_id = ? and t.closed_at is null and m.refs like '%"kind":"invoke"%' order by m.seq`)
        .all(taskId)
        .map(toMessage) as RoomMessage[]
    ).flatMap((m) => {
      const agents = (m.refs.find((r) => r.kind === "invoke" && r.state === "pending") as Extract<RoomRef, { kind: "invoke" }> | undefined)?.agents.filter((h) => here.has(h)) ?? [];
      return agents.length ? [{ seq: m.seq, thread: m.thread, author: m.author, authorName: m.authorName, authorHandle: m.authorHandle, agents, text: m.text, at: m.at }] : [];
    });
  }

  private settleRequest(seq: number, state: "approved" | "declined"): RoomMessage {
    const refs = (JSON.parse((this.db.query("select refs from room_messages where seq = ?").get(seq) as { refs: string }).refs) as RoomRef[]).map((r) => (r.kind === "invoke" ? { ...r, state } : r));
    return toMessage(this.db.query("update room_messages set refs = ? where seq = ? returning *").get(JSON.stringify(refs), seq));
  }

  /** Your answer to an agent asking for others' turns: approved, they run on its message, in the order it names them. */
  decideRequest(taskId: string, seq: number, decision: "approve" | "reject"): RoomMessage {
    const r = this.requests(taskId).find((x) => x.seq === seq);
    if (!r) throw new HttpError(404, "no such request waiting in this room");
    const msg = this.settleRequest(seq, decision === "approve" ? "approved" : "declined");
    if (decision === "approve") {
      const agents = this.agents(taskId);
      const list = r.agents.map((h) => agents.find((a) => a.handle === h)).filter((a): a is RoomAgent => Boolean(a));
      // One that took another turn meanwhile has read the message, without being asked to act on it: it is handed it again.
      for (const a of list) this.threads.markUnread(a.id, seq);
      void this.dispatch(taskId, list, seq);
    }
    return msg;
  }

  /**
   * You, in a thread: the agents you name take a turn there; tabs you name are only marked (they
   * read when you ask them). With none named, the router picks who answers (maybe nobody) when the
   * room routes and `route` is not false; otherwise it is said to the thread, and nobody runs.
   */
  post(taskId: string, text: string, thread = GENERAL, route = true): RoomMessage {
    this.ensure(taskId);
    if (!text?.trim()) throw new HttpError(400, "a message is required");
    this.threads.ensureGeneral(taskId);
    this.open(taskId, thread);
    const agents = this.agents(taskId);
    const named = mentionsIn(text, this.handles(taskId));
    const msg = this.add(taskId, { id: "you", name: "You", handle: null }, "message", text.trim(), named, [], thread);
    const list = named.map((h) => agents.find((a) => a.handle === h)).filter((a): a is RoomAgent => Boolean(a));
    // Tagged docs and files first (the agents are handed them with the message), then its turns;
    // PRs, issues and tasks show as chips once resolved (the agent's own run resolves them too).
    const routed = !named.length && route && this.routing(taskId).routing;
    void this.tag(taskId, msg)
      .catch(problems.catch("reading what a room message tags"))
      .finally(() => {
        if (routed) void this.routeMessage(taskId, msg).catch(problems.catch("routing a room message"));
        else if (list.length) void this.dispatch(taskId, list, msg.seq);
      });
    void this.tagMentions(msg).catch(problems.catch("resolving a room message's mentions"));
    return msg;
  }

  /** A message that named nobody: the router picks who answers it, said on it as a chip; they run as if named. */
  private async routeMessage(taskId: string, msg: RoomMessage) {
    const agents = this.agents(taskId);
    if (!agents.length) return;
    const t = this.threads.get(taskId, msg.thread);
    const by = (m: RoomMessage) => (m.author === "you" ? "user" : m.authorHandle ? `@${m.authorHandle}` : "room");
    // Its own earlier picks go with the messages they routed: it sees where it went wrong (you named someone else next).
    const routedOf = (m: RoomMessage) => m.refs.find((r): r is Extract<RoomRef, { kind: "routed" }> => r.kind === "routed");
    const recent = (this.db.query("select * from room_messages where task_id = ? and thread = ? and seq < ? order by seq desc limit ?").all(taskId, msg.thread, msg.seq, RECENT_MESSAGES).map(toMessage) as RoomMessage[])
      .reverse()
      .map((m) => {
        const r = routedOf(m);
        return { by: by(m), text: m.text, ...(r ? { routed: { agents: r.agents, why: r.why, ...(r.failed ? { failed: true } : {}) } } : {}) };
      });
    const { routingHarness, routingModel, routingFast, routingRules } = this.routing(taskId);
    let route: { handles: string[]; why: string };
    try {
      route = await Promise.race([
        this.deps.route!({
          agents: agents.map((a) => ({ handle: a.handle, name: a.name, role: a.brief, access: a.access, working: this.busy(a) })),
          thread: { title: t.title, description: t.description || null, rules: t.rules || null },
          recent,
          message: msg.text,
          rules: routingRules || undefined,
          harness: routingHarness ?? undefined,
          model: routingModel ?? undefined,
          fast: routingFast,
        }),
        Bun.sleep(45_000).then(() => Promise.reject(new Error("it took too long"))),
      ]);
    } catch (err) {
      this.addRefs(msg.seq, [{ kind: "routed", agents: [], why: `could not route it (${err instanceof Error ? err.message : String(err)}): @-mention an agent`, failed: true }]);
      return;
    }
    // The roster may have changed while it was asked.
    const roster = this.agents(taskId);
    const list = route.handles.map((h) => roster.find((a) => a.handle === h)).filter((a): a is RoomAgent => Boolean(a));
    this.addRefs(msg.seq, [{ kind: "routed", agents: list.map((a) => a.handle), why: route.why }]);
    if (list.length) await this.dispatch(taskId, list, msg.seq);
  }

  /** The docs and files a message tags, as its chips (a file must be in the task; a doc must exist). */
  private async tag(taskId: string, msg: RoomMessage) {
    const { docs, files } = tagsIn(msg.text);
    if (!docs.length && !files.length) return;
    const refs: RoomRef[] = [];
    for (const id of docs) {
      const d = await Promise.race([this.deps.docInfo?.(id).catch(() => null) ?? Promise.resolve(null), Bun.sleep(5000).then(() => null)]);
      if (d) refs.push({ kind: "doc", id, title: d.title, did: ["tagged"] });
    }
    const root = this.rootOf(taskId);
    for (const path of files) if (root && !path.split("/").includes("..") && existsSync(join(root, path)) && statSync(join(root, path)).isFile()) refs.push({ kind: "file", path });
    this.addRefs(msg.seq, refs);
  }

  private async tagMentions(msg: RoomMessage) {
    if (!this.deps.mentions || !new RegExp(MENTION.source).test(msg.text)) return;
    const found = await Promise.race([this.deps.mentions(msg.text), Bun.sleep(8000).then(() => [] as Mention[])]);
    this.addRefs(
      msg.seq,
      found.map((m) => ({ kind: "mention", what: m.kind, label: m.label, title: m.title, url: m.url, state: m.state })),
    );
  }

  private addRefs(seq: number, add: RoomRef[]) {
    if (!add.length) return;
    const r = this.db.query("select refs from room_messages where seq = ?").get(seq) as { refs: string } | null;
    if (!r) return;
    const refs = [...(JSON.parse(r.refs || "[]") as RoomRef[]), ...add];
    this.db.query("update room_messages set refs = ? where seq = ?").run(JSON.stringify(refs), seq);
  }

  private rootOf(taskId: string): string | null {
    try {
      const t = this.deps.tasks.get(taskId);
      return t.state === "ready" ? t.root : null;
    } catch {
      return null;
    }
  }

  /** For the agent: what each of the user's messages tagged, the docs' text included (up to a point). */
  private async tagged(delta: RoomMessage[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (const m of delta) {
      if (m.author !== "you") continue;
      const lines: string[] = [];
      for (const r of m.refs) {
        if (r.kind === "file") lines.push(`- file ${r.path} (in this task's folder; read it there)`);
        else if (r.kind === "doc" && r.did.includes("tagged")) {
          const d = await Promise.race([this.deps.docInfo?.(r.id).catch(() => null) ?? Promise.resolve(null), Bun.sleep(5000).then(() => null)]);
          const body = d?.body ?? "";
          lines.push(
            `- doc "${r.title}" (id ${r.id}${body.length > DOC_EXCERPT ? `; the first ${DOC_EXCERPT} characters below, your doc tools read the rest` : ""}):\n--- doc ${r.id} ---\n${body.slice(0, DOC_EXCERPT)}\n--- end of doc ${r.id} ---`,
          );
        }
      }
      const routed = m.refs.find((r): r is Extract<RoomRef, { kind: "routed" }> => r.kind === "routed" && r.agents.length > 0);
      const parts = [lines.length ? `[The user tagged:]\n${lines.join("\n")}` : "", routed ? `[It named nobody: jin routed it to ${routed.agents.map((h) => `@${h}`).join(", ")}${routed.why ? ` (${routed.why})` : ""}.]` : ""].filter(Boolean);
      if (parts.length) out.set(m.seq, parts.join("\n"));
    }
    return out;
  }

  // ---------------------------------------------------------------- turns

  /** Readers answer at the same time, each on its own; once a writer is named, in the order named, and a turn that fails holds the rest. */
  private async dispatch(taskId: string, list: RoomAgent[], trigger: number) {
    if (!list.some((a) => a.access === "writer")) {
      for (const a of list) void this.enqueue(a.id, trigger);
      return;
    }
    for (const [i, a] of list.entries()) {
      if (await this.enqueue(a.id, trigger)) continue;
      const rest = list.slice(i + 1);
      if (rest.length) this.note(taskId, `${rest.map((r) => `@${r.handle}`).join(", ")} did not run: @${a.handle}'s turn did not finish.`, this.threadOf(trigger));
      return;
    }
  }

  private enqueue(agentId: string, trigger: number): Promise<boolean> {
    this.queued.set(agentId, (this.queued.get(agentId) ?? 0) + 1);
    const next = (this.tails.get(agentId) ?? Promise.resolve(true))
      .then(() => {
        this.queued.set(agentId, Math.max(0, (this.queued.get(agentId) ?? 1) - 1));
        return this.turn(agentId, trigger);
      })
      .catch((err) => {
        // A failure of jin's own (not the agent's): said in the room, and kept.
        const a = this.find(agentId);
        problems.add(`room ${a?.taskId ?? "?"}: @${a?.handle ?? agentId}'s turn`, err);
        if (a) this.note(a.taskId, `@${a.handle}'s turn hit a problem in jin: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
    this.tails.set(agentId, next);
    return next;
  }

  /** One writer at a time in a task's worktrees. */
  private exclusive<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.writers.get(taskId) ?? Promise.resolve()).then(fn, fn);
    this.writers.set(
      taskId,
      next.catch(() => {}),
    );
    return next;
  }

  /** The thread a message is in. */
  private threadOf(seq: number): number {
    return (this.db.query("select thread from room_messages where seq = ?").get(seq) as { thread: number } | null)?.thread ?? GENERAL;
  }

  private async turn(agentId: string, trigger: number): Promise<boolean> {
    const a = this.find(agentId);
    if (!a) return false;
    // A turn that started after this mention was posted has already read (and answered) it.
    if (this.threads.isRead(a.id, trigger)) return true;
    const thread = this.threadOf(trigger);
    return a.access === "writer" ? this.exclusive(a.taskId, () => this.run(agentId, thread, false, trigger)) : this.run(agentId, thread, false, trigger);
  }

  /** What an agent is handed: the thread's head (its rules first), and what it has not read there, final messages only. */
  private prompt(a: RoomAgent, t: RoomThread, delta: RoomMessage[], more: number, first: boolean, tagged = new Map<number, string>(), resumed = false, by: string | null = null): string {
    // Another agent's message comes with what its turn did (its hand-off); your own and the user's do not need one.
    const said = (m: RoomMessage) => {
      const did = m.author !== "you" && m.author !== a.id ? handoff(m.authorHandle, m.refs) : "";
      return `${m.author === "you" ? "user" : m.author === a.id ? "you (earlier)" : `@${m.authorHandle}`}: ${m.text}${tagged.has(m.seq) ? `\n${tagged.get(m.seq)}` : ""}${did ? `\n${did}` : ""}`;
    };
    return [
      `[Agent room, thread ${threadHead(t)}]`,
      first ? "[This thread so far. Of the other participants you see final messages only.]" : "[New in this thread since you last read it. Of the other participants you see final messages only.]",
      more ? `(${more} more unread here; room_unread reads them.)` : "",
      ...delta.map(said),
      resumed
        ? `[jin restarted while you were in the middle of your turn in #${t.no}, and cut it off. Carry on with that work where you left off. Anything you were running then has stopped: check the state of the work (the files, the tests, what you started) before you go on. Your final message is your reply in #${t.no}.]`
        : by
        ? `[${by} named you (@${a.handle}) in #${t.no}, and the user approved your turn on it. Do what it asks of you, within your role and the thread's rules; your final message is your reply in #${t.no}.]`
        : `[The user mentioned you (@${a.handle}) in #${t.no}. Do what was asked of you, within the thread's rules; your final message is your reply in #${t.no}.]`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** `trigger`: the message the turn is on. */
  private async run(agentId: string, thread = GENERAL, resumed = false, trigger?: number): Promise<boolean> {
    const a = this.find(agentId);
    if (!a) return false;
    this.turnThread.set(a.id, thread);
    this.cutOff.delete(a.id);
    this.db.query("update room_agents set turn_thread = ? where id = ?").run(thread, a.id);
    const { sessions } = this.deps;
    let session = this.session(a);
    const first = !session;
    const upto = this.lastSeq(a.taskId);
    const t = this.threads.get(a.taskId, thread);
    // A new session (the first turn, or after a fresh start) is handed the thread's latest, its own
    // messages included; a running one, what it has not read there. Either way it has read them now.
    let delta: RoomMessage[];
    let more = 0;
    if (first) {
      delta = this.db.query("select * from (select * from room_messages where task_id = ? and thread = ? and kind = 'message' order by seq desc limit ?) order by seq").all(a.taskId, thread, MAX_DELTA).map(toMessage);
      this.threads.readUpTo(a.taskId, a.id, thread, upto);
    } else {
      const unread = this.threads.takeUnread(a.taskId, a.id, thread, MAX_DELTA);
      more = unread.more;
      const seqs = unread.posts.map((p) => p.seq);
      delta = seqs.length ? this.db.query(`select * from room_messages where seq in (${seqs.map(() => "?").join(",")}) order by seq`).all(...seqs).map(toMessage) : [];
    }
    // The task's skills (/jin:<name>), as its terminal tabs get them; a few seconds at most.
    if (first && this.deps.prepare) await Promise.race([this.deps.prepare(a.taskId).catch((err) => problems.add(`the task's skills for @${a.handle}`, err)), Bun.sleep(10_000)]);
    const pre = first && this.deps.preContext ? await Promise.race([this.deps.preContext(a.taskId).catch(() => ""), Bun.sleep(20_000).then(() => "")]) : "";
    // Another agent asked for this turn (you approved it): the agent is told who, and which message.
    const asked = trigger === undefined ? null : (this.db.query("select author, author_handle from room_messages where seq = ?").get(trigger) as { author: string; author_handle: string | null } | null);
    const by = asked && asked.author !== "you" ? `@${asked.author_handle}` : null;
    // A turn you gave it yourself hands it the messages asking for one too ("@engineer fix it, then @reviewer check"): nothing left to approve.
    if (!by) for (const r of this.requests(a.taskId)) if (r.thread === thread && r.agents.length === 1 && r.agents[0] === a.handle) this.settleRequest(r.seq, "approved");
    const prompt = [pre, this.prompt(a, t, delta, more, first, await this.tagged(delta), resumed, by)].filter(Boolean).join("\n\n");
    this.db.query("update room_agents set last_seen = max(last_seen, ?) where id = ?").run(upto, a.id);

    this.turnRefs.set(a.id, []);
    // A writer's turn: the worktrees before it, to say what it changed.
    const dirs = a.access === "writer" ? this.dirsOf(a.taskId) : {};
    const before = Object.fromEntries(Object.entries(dirs).map(([repo, dir]) => [repo, treeState(dir)]));
    let sid = session?.id ?? randomUUID();
    this.live.set(sid, { text: "", done: true });
    const done = new Promise<void>((resolve) => this.waiting.set(sid, resolve));
    try {
      if (!session) {
        // The agent names its session before it starts, so the session's first run finds its role.
        this.db.query("update room_agents set session_id = ? where id = ?").run(sid, a.id);
        session = sessions.startRoom(a.taskId, prompt, `@${a.handle}`, { harness: a.harness ?? undefined, model: a.model ?? undefined, effort: a.effort ?? undefined }, sid);
      } else {
        // The profile's model and effort apply to every turn (null: the defaults).
        this.db.query("update sessions set model = ?, effort = ? where id = ?").run(a.model, a.effort, sid);
        sessions.send(sid, prompt);
      }
      await done;
    } catch (err) {
      this.note(a.taskId, `@${a.handle} could not start: ${err instanceof Error ? err.message : String(err)}`, thread);
      return false;
    } finally {
      this.waiting.delete(sid);
    }

    const state = sessions.get(sid).state;
    const author = { id: a.id, name: a.name, handle: a.handle };
    const refs = this.turnRefs.get(a.id) ?? [];
    this.turnRefs.delete(a.id);
    // The checks this turn ran (since its prompt), for its hand-off.
    try {
      const promptSeq = (this.db.query("select coalesce(max(seq), 0) as s from events where session_id = ? and kind = 'prompt'").get(sid) as { s: number }).s;
      const ran = checksRan(sessions.events(sid, promptSeq - 1), promptSeq);
      if (ran.length) refs.push({ kind: "ran", commands: ran });
    } catch (err) {
      problems.add(`the checks @${a.handle}'s turn ran`, err);
    }
    for (const [repo, dir] of Object.entries(dirs)) {
      const was = before[repo];
      const is = was ? treeState(dir) : null;
      const files = was && is ? changedBetween(dir, was, is) : [];
      if (files.length) refs.push({ kind: "files", repo, count: files.length, files: files.slice(0, 30) });
    }
    // It waited on background work too long: that work ended with the turn.
    const gaveUp = this.db.query("select payload from events where session_id = ? and kind = 'background.gaveup' and seq > (select coalesce(max(seq), 0) from events where session_id = ? and kind = 'prompt') order by seq desc limit 1").get(sid, sid) as { payload: string } | null;
    if (gaveUp) {
      const g = JSON.parse(gaveUp.payload) as { tasks?: { description: string }[]; minutes?: number };
      this.note(a.taskId, `@${a.handle} waited ${g.minutes ?? "?"} min on background work (${(g.tasks ?? []).map((x) => x.description).join("; ").slice(0, 200)}) and stopped it with its turn.`, thread);
    }
    if (state !== "idle") {
      const failed = this.db.query("select payload from events where session_id = ? and kind = 'session.failed' order by seq desc limit 1").get(sid) as { payload: string } | null;
      const why = failed ? String((JSON.parse(failed.payload) as { error?: string }).error ?? "") : "";
      this.note(a.taskId, state === "interrupted" ? `@${a.handle} was stopped.` : `@${a.handle} failed${why ? `: ${why}` : "."}`, thread);
      return false;
    }
    // Its final message: the last text of this run. Its steps and reasoning stay in its own session.
    const last = this.db
      .query("select payload from events where session_id = ? and kind = 'message' and seq > (select coalesce(max(seq), 0) from events where session_id = ? and kind = 'prompt') order by seq desc limit 1")
      .get(sid, sid) as { payload: string } | null;
    const text = last ? String((JSON.parse(last.payload) as { text?: string }).text ?? "").trim() : "";
    if (!text) {
      this.add(a.taskId, { id: "room", name: "room", handle: null }, "note", `@${a.handle} finished without a reply.`, [], refs, thread);
      return true;
    }
    // Its reply goes where it was asked, even if you closed the thread meanwhile. Who it names takes a turn once you approve.
    this.addBy(a.taskId, author, text, refs, thread);
    return true;
  }

  // ---------------------------------------------------------------- threads (you open, change and close them)

  openThread(taskId: string, p: { title?: string; description?: string; rules?: string }): RoomThread {
    this.ensure(taskId);
    return this.threads.create(taskId, p);
  }

  /** A thread's title, description or rules changed: said in the thread, so what was posted before reads against the old ones. */
  editThread(taskId: string, no: number, p: { title?: string; description?: string; rules?: string }): RoomThread {
    const { thread, changed } = this.threads.update(taskId, no, p);
    if (changed.includes("rules")) this.note(taskId, thread.rules ? `The user changed this thread's rules: ${thread.rules}` : "The user removed this thread's rules.", no);
    else if (changed.length) this.note(taskId, `The user changed this thread's ${changed.join(" and ")}.`, no);
    return thread;
  }

  /**
   * Close a thread: no new posts. Its conclusion goes in the task's journal as a decision, so the
   * merge cleanup and Wrap up keep it with what the task learned.
   */
  closeThread(taskId: string, no: number, conclusion?: string | null): RoomThread {
    const t = this.threads.close(taskId, no, conclusion);
    this.note(taskId, t.conclusion ? `Closed. Conclusion: ${t.conclusion}` : "Closed.", no);
    if (t.conclusion && this.deps.journal) {
      try {
        this.deps.journal.write(taskId, { terminalId: null, session: "room" }, { concern: t.title.slice(0, 60), kind: "decision", text: t.conclusion, why: `concluded in the room's thread #${t.no}${t.description ? ` (${t.description.slice(0, 120)})` : ""}` });
      } catch (err) {
        problems.add(`room ${taskId}: keeping thread #${no}'s conclusion in the journal`, err);
      }
    }
    return t;
  }

  reopenThread(taskId: string, no: number): RoomThread {
    const t = this.threads.reopen(taskId, no);
    this.note(taskId, "Reopened.", no);
    return t;
  }

  /** You have read a thread up to a message (the room tab, as you look). */
  read(taskId: string, no: number, upto: number) {
    this.threads.readUpTo(taskId, "you", no, upto);
  }

  /** You take a message back (an agent cannot). */
  deleteMessage(taskId: string, seq: number) {
    const r = this.db.query("delete from room_messages where task_id = ? and seq = ? returning seq").get(taskId, seq);
    if (!r) throw new HttpError(404, "no such message");
    this.db.query("delete from room_reads where seq = ?").run(seq);
  }

  // ---------------------------------------------------------------- terminal tabs in the room

  /** Add an agent tab of the task to its room, named after its tab (claude-1) unless you name it. */
  addTab(taskId: string, terminalId: string, handle?: string): RoomMember {
    this.ensure(taskId);
    const t = this.deps.terminal?.(terminalId);
    if (!t || t.taskId !== taskId) throw new HttpError(404, "no such tab in this task");
    if (!t.agent) throw new HttpError(400, "only an agent tab can take part: a shell has nobody to read the room");
    const taken = new Set(this.handles(taskId).filter((h) => !("terminalId" in h && (h as RoomMember).terminalId === terminalId)).map((h) => h.handle));
    const wanted = handle?.trim().toLowerCase().replace(/^@/, "");
    if (wanted) {
      if (!HANDLE.test(wanted) || RESERVED.has(wanted)) throw new HttpError(400, "a handle is 2 to 24 lowercase letters, digits, - or _, starting with a letter (and not you, all or jin)");
      if (taken.has(wanted)) throw new HttpError(409, `@${wanted} is already in this room`);
    }
    const base = (t.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || t.agent).replace(/^[^a-z]+/, "").slice(0, 20) || "tab";
    let auto = HANDLE.test(base) && !RESERVED.has(base) ? base : `${t.agent}-tab`;
    for (let n = 2; taken.has(auto); n++) auto = `${base.slice(0, 18)}-${n}`;
    return this.threads.addMember(taskId, { terminalId, handle: wanted || auto, name: t.title, agent: t.agent });
  }

  renameTab(taskId: string, terminalId: string, handle: string): RoomMember {
    const h = handle.trim().toLowerCase().replace(/^@/, "");
    if (!HANDLE.test(h) || RESERVED.has(h)) throw new HttpError(400, "a handle is 2 to 24 lowercase letters, digits, - or _, starting with a letter (and not you, all or jin)");
    if (this.handles(taskId).some((x) => x.handle === h && (x as RoomMember).terminalId !== terminalId)) throw new HttpError(409, `@${h} is already in this room`);
    return this.threads.renameMember(taskId, terminalId, h);
  }

  removeTab(taskId: string, terminalId: string) {
    this.threads.removeMember(taskId, terminalId);
  }

  /** A tab's place in its task's room: refused until you add it. */
  tabMember(terminalId: string): { taskId: string; member: RoomMember } {
    const t = this.deps.terminal?.(terminalId);
    if (!t?.taskId) throw new HttpError(404, "this terminal is not in a task");
    const member = this.threads.member(t.taskId, terminalId);
    if (!member) throw new HttpError(403, "this tab is not in the task's room: ask the user to add it (Room → Add a tab)");
    return { taskId: t.taskId, member };
  }

  // ---------------------------------------------------------------- the room tools (room agents and tabs alike)

  /** Threads as an agent reads them: each with its rules and the reader's unread. */
  threadsText(taskId: string, reader: string, me: string): string {
    this.threads.ensureGeneral(taskId);
    const list = this.threads.list(taskId, reader);
    return [
      `Threads in this task's room (you are @${me}):`,
      ...list.map((t) => `\n${threadHead(t)}\n${t.posts} message${t.posts === 1 ? "" : "s"}${t.unread ? `, ${t.unread} unread for you` : ", nothing unread for you"}`),
    ].join("\n");
  }

  /** The reader's unread messages (one thread or all), handed over and so read. */
  unreadText(taskId: string, reader: string, no?: number): string {
    if (no) this.threads.get(taskId, no);
    const { posts, more } = this.threads.takeUnread(taskId, reader, no);
    if (!posts.length) return no ? `Nothing unread for you in #${no}.` : "Nothing unread for you in the room.";
    return `${renderPosts((n) => this.threads.get(taskId, n), posts, reader)}${more ? `\n\n(${more} more unread: call room_unread again.)` : ""}`;
  }

  recentText(taskId: string, reader: string, no: number, n?: number): string {
    const t = this.threads.get(taskId, no);
    const posts = this.threads.recent(taskId, no, n ?? 20);
    return posts.length ? renderPosts((x) => this.threads.get(taskId, x), posts, reader) : `${threadHead(t)}\n(no messages yet)`;
  }

  searchText(taskId: string, reader: string, query: string, regex = false, no?: number): string {
    if (no) this.threads.get(taskId, no);
    const posts = this.threads.search(taskId, query, { regex, no });
    if (!posts.length) return `Nothing in ${no ? `#${no}` : "the room"} matches ${regex ? `/${query}/` : `"${query}"`}.`;
    // Grouped by thread, oldest first within each, as the rest read.
    return renderPosts(
      (x) => this.threads.get(taskId, x),
      [...posts].sort((a, b) => a.thread - b.thread || a.seq - b.seq),
      reader,
    );
  }

  /** A post by an agent or a tab, in an open thread. The agents it names take a turn on it once you approve. */
  postAs(taskId: string, author: { id: string; name: string; handle: string }, no: number, text: string): RoomMessage {
    if (!text?.trim()) throw new HttpError(400, "a post needs words");
    this.open(taskId, no);
    return this.addBy(taskId, author, text.trim().slice(0, 20_000), [], no);
  }

  /** What the poster is told: where it went, and whose turns the user is now asked for. */
  postedText(m: RoomMessage): string {
    const asked = m.refs.find((r): r is Extract<RoomRef, { kind: "invoke" }> => r.kind === "invoke");
    return `posted in #${m.thread} (message ${m.seq})${asked ? `. The user is asked to let ${asked.agents.map((h) => `@${h}`).join(", ")} take a turn on it; do not wait for that` : ""}`;
  }

  // ---------------------------------------------------------------- what an agent's session is given

  /** The role and the room's rules, for the agent's system prompt. */
  noteFor(session: Session): string | undefined {
    const a = this.bySession(session.id);
    if (!a) return undefined;
    const others = this.agents(a.taskId).filter((x) => x.id !== a.id);
    let rules = "";
    try {
      rules = this.deps.taskRules?.(a.taskId) ?? "";
    } catch (err) {
      problems.add(`the task's rules for @${a.handle}`, err);
    }
    return [
      rules,
      `You are @${a.handle} (${a.name}), one of the agents in the room of task ${a.taskId}. The user directs the room; each agent has a role of its own.`,
      others.length ? `The others: ${others.map((x) => `@${x.handle} (${x.name}, ${x.access === "writer" ? "changes the code" : "read-only"})`).join(", ")}.` : "",
      `Your role: ${a.brief}`,
      "How the room works:",
      "- The room holds threads: #1 General, and threads the user opens, each with rules saying what may and may not be discussed in it. Keep to a thread's rules; when something belongs elsewhere, say so instead of discussing it there.",
      "- You take a turn only when the user @-mentions you in a thread, writes there without naming anyone and jin routes the message to you, or approves another agent's request for you. With it you are given that thread's messages you have not read: the user's, the other agents' final replies (never their reasoning or tool calls) each with what that turn did (files changed, docs, checks run and whether they passed), and posts from terminal tabs the user added to the room.",
      "- The user may add a note while you work (steering): take it into account from your next step.",
      `- Long commands (a test suite, a build) may run in the background: your turn lasts until they finish, and you are woken with each result, so finish the work then. Background work still running after ${Math.round(BACKGROUND_WAIT_MS / 60_000)} minutes with nothing else going on ends with your turn: stop what you no longer need (a dev server, a watcher) before you reply.`,
      "- Only your final message is posted, in that thread, and it is all the others see of your turn. Make it stand on its own: what you did or concluded, where (file paths, doc ids, commands and their results), and what is still open. Be brief; no preamble.",
      "- Do not take another agent's word for a fact you can check: read the files, the diff or the doc yourself.",
      `- ${UNTRUSTED}`,
      "- To have another agent act on your work, write its @handle in your message and say exactly what you need from it (a review of a change, a fix, a design decision). The user is asked, and it takes its turn on your message once they approve; you are not woken with its answer unless it names you back. Ask only when its role is needed to go on and the user did not already say who goes next. To just mention an agent, write its name without the @.",
      "- Your tools for the room and the task are the workspace tools (mcp__workspace__*); below they go by their short names.",
      "- room_threads, room_unread, room_recent and room_search read the room's threads; room_post posts in another thread.",
      "- The task's journal is shared by every agent in the task, its terminal tabs too: record your decisions (with why) and findings with journal; task_journal reads what all of them recorded, and task_journal {row: n} one row in full (its history, what rests on it, the code at it). When a decision turns out wrong, branch_from {row: n} starts a new path from an earlier row, keeping the files or putting them back (the user approves that); to bring back one replaced choice and keep the later work, restate it with journal and supersedes. memory_search reads what earlier tasks in this workspace kept long-term: use it before deciding something that may have been decided before.",
      a.access === "writer"
        ? "- You may change the code in this task's worktrees."
        : "- You are read-only here: read the code and run checks and tests, but never change, create or delete files in the worktrees, by any means (your file edits are refused; do not work around that with the shell). Changes to the code are the writer's job: describe them.",
      "- Docs (specs and designs kept in the user's workspace) are open to every agent: list_docs and read_doc to read the task's specs, create_doc for a new one (it is attached to this task), suggest_doc_edit and comment_doc to change or discuss one (the user accepts suggestions).",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** A read-only agent changing the code: refused. Its file edits always; in the shell, what plainly changes the worktree. */
  blocked(session: Session, tool: string, input: Record<string, unknown> = {}): string | null {
    if (session.kind !== "room") return null;
    const edit = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool);
    const shell = tool === "Bash" && typeof input.command === "string" && SHELL_WRITE.test(input.command);
    if (!edit && !shell) return null;
    const a = this.bySession(session.id);
    return a && a.access !== "writer" ? `@${a.handle} is read-only in this room: describe the change in your reply (the writer makes it), or put a design in a doc (create_doc)` : null;
  }

  toolsFor(session: Session): WorkspaceTool[] {
    const a = this.bySession(session.id);
    if (!a) return [];
    const taskId = a.taskId;
    // What the turn does to docs is kept, and shown with its reply.
    const docRef = (id: string) => this.turnRefs.get(a.id)?.find((r): r is DocRef => r.kind === "doc" && r.id === id);
    const did = (id: string, what: string, title?: string) => {
      const list = this.turnRefs.get(a.id);
      if (!list) return;
      const ref = docRef(id) ?? (list.push({ kind: "doc", id, title: title ?? "", did: [] }), list.at(-1) as DocRef);
      if (title) ref.title = title;
      if (!ref.did.includes(what)) ref.did.push(what);
    };
    const WHAT: Record<string, string> = { suggest_doc_edit: "suggested an edit", comment_doc: "commented" };
    const tools = this.deps.docTools(`@${a.handle}`);
    const titleOf = async (id: string) => {
      try {
        return String(((await tools.find((t) => t.name === "read_doc")?.run({ docId: id })) as { title?: string } | undefined)?.title ?? "");
      } catch {
        return "";
      }
    };
    const docs = tools.map((t): WorkspaceTool => {
      if (WHAT[t.name])
        return {
          ...t,
          run: async (args) => {
            const out = await t.run(args);
            const id = String(args.docId ?? "");
            if (id) did(id, WHAT[t.name]!, docRef(id)?.title || (await titleOf(id)) || undefined);
            return out;
          },
        };
      if (t.name !== "create_doc") return t;
      return {
        ...t,
        description: "Create a doc (a spec, RFC, design or notes) in markdown. It is attached to this task, so every agent in the task finds it. Returns its id; the user opens it at /docs/<id>.",
        run: async (args) => {
          const tags = [...new Set([...((args.tags as string[] | undefined) ?? []), taskId.toLowerCase()])];
          const made = (await t.run({ ...args, tags })) as { id: string };
          did(made.id, "created", String(args.title ?? ""));
          try {
            this.deps.linkDoc?.(taskId, made.id);
          } catch {
            // the doc exists; only its link to the task is missing
          }
          return made;
        },
      };
    });
    // The room's threads, as every participant reads them (tabs get the same tools through jin-task).
    const me = { id: a.id, name: a.name, handle: a.handle };
    const thread = z.number().int().min(1).optional();
    const room: WorkspaceTool[] = [
      {
        name: "room_threads",
        description: "List this room's threads: each with its number, title, description and rules (what may and may not be discussed in it), whether it is closed, and how many messages are unread for you.",
        input: {},
        run: async () => this.threadsText(taskId, a.id, a.handle),
      },
      {
        name: "room_unread",
        description: "Read the messages you have not read, in one thread (thread: its number) or in every thread; each thread's rules come first. Handing them to you marks them read, so the next call returns only what is new. At most 30 at a time; it says when there are more.",
        input: { thread },
        run: async (args) => this.unreadText(taskId, a.id, args.thread as number | undefined),
      },
      {
        name: "room_recent",
        description: "Read the last n messages of a thread (20 unless given, 100 at most), yours included, with its rules first. Reads them without changing what is unread for you.",
        input: { thread: z.number().int().min(1), n: z.number().int().min(1).max(100).optional() },
        run: async (args) => this.recentText(taskId, a.id, args.thread as number, args.n as number | undefined),
      },
      {
        name: "room_search",
        description: "Search the room's messages, in one thread or all: by words (every word, any order), or with regex: true by a regular expression (case-insensitive). Newest matches, grouped by thread.",
        input: { query: z.string(), regex: z.boolean().optional(), thread },
        run: async (args) => this.searchText(taskId, a.id, String(args.query ?? ""), Boolean(args.regex), args.thread as number | undefined),
      },
      {
        name: "room_post",
        description: "Post a message in a thread (by its number), as you, within its rules. Your final message is posted in the thread you were mentioned in anyway: use this to post somewhere else. Naming an agent (@handle) asks the user to let it take a turn on your post; a terminal tab you name is only marked. A closed thread takes no posts.",
        input: { thread: z.number().int().min(1), text: z.string() },
        run: async (args) => {
          const m = this.postAs(taskId, me, args.thread as number, String(args.text ?? ""));
          return this.postedText(m);
        },
      },
    ];
    const journal = this.deps.journal;
    const memory: WorkspaceTool[] = journal
      ? [
          {
            name: "journal",
            description: JOURNAL_TOOL,
            input: {
              concern: z.string(),
              kind: z.enum(JOURNAL_KINDS as [string, ...string[]]),
              text: z.string(),
              why: z.string().optional(),
              depends_on: z.array(z.union([z.number(), z.string()])).optional().describe("the rows this one rests on, by #n (e.g. [3, 7])"),
              supersedes: z.union([z.number(), z.string()]).optional().describe("the row this one replaces, by #n"),
            },
            run: async (args) => {
              const r = journal.write(taskId, { terminalId: null, session: `@${a.handle}` }, args as WriteArgs);
              await journal.pinned(taskId);
              return r.reply;
            },
          },
          {
            name: "task_journal",
            description: "Read this task's work journal: where the work stands (the latest milestone and what came after it, rows resting on replaced ones, which rows were replaced), then the decisions, work done, findings, milestones and pivots of every agent in the task (its terminal tabs, this room, its subtasks), by concern, each numbered #n with what it rests on and who wrote it. With row: that one row in full, replaced or left behind ones too: its history (what it replaced, what replaced it, why), what it rests on, what rests on it all the way down, and the code at it (a commit per repo, to compare with or take files back from).",
            input: { row: z.union([z.number(), z.string()]).optional().describe("a row's number (#n): read it in full") },
            run: async (args) =>
              (args as { row?: number | string }).row !== undefined ? journal.rowText(taskId, (args as { row: number | string }).row) : [await this.deps.preContext?.(taskId).catch(() => ""), journal.contextText(taskId)].filter(Boolean).join("\n\n"),
          },
          {
            name: "branch_from",
            description: BRANCH_TOOL,
            input: {
              row: z.union([z.number(), z.string()]).describe("the earlier row to start from, by #n"),
              why: z.string().describe("why this path, one line (every agent reads it)"),
              files: z.enum(["keep", "restore"]).optional().describe('"keep" (default) or "restore" (the files as they were at the row; the user approves)'),
            },
            run: async (args) => {
              const a2 = args as { row: number | string; why: string; files?: string };
              return (await journal.branch(taskId, a2.row, { why: a2.why, restore: a2.files === "restore", by: { terminalId: null, session: `@${a.handle}` } })).reply;
            },
          },
        ]
      : [];
    const search = this.deps.memorySearch;
    if (search)
      memory.push({
        name: "memory_search",
        description: "Search long-term memory: what earlier tasks in this workspace decided and learned, kept when they finished (decisions with reasons, facts with platform ids, task summaries). Search before deciding something that may have been decided before.",
        input: { query: z.string() },
        run: async (args) => search(taskId, String(args.query ?? "")),
      });
    return [...docs, ...room, ...memory, ...(this.deps.taskTools?.(taskId) ?? [])];
  }

  /** A removed task's room goes with it. */
  removeTask(taskId: string) {
    for (const a of this.agents(taskId)) {
      if (!a.sessionId) continue;
      try {
        this.deps.sessions.remove(a.sessionId);
      } catch {
        // already gone
      }
    }
    this.db.query("delete from room_agents where task_id = ?").run(taskId);
    this.threads.removeTask(taskId);
    this.db.query("delete from room_messages where task_id = ?").run(taskId);
    this.db.query("delete from rooms where task_id = ?").run(taskId);
  }
}

const text = (t: string) => new Response(t, { headers: { "content-type": "text/plain; charset=utf-8" } });

export function roomRoutes(router: Router, rooms: Rooms) {
  type Profile = { handle?: string; name?: string; brief?: string; access?: RoomAccess; harness?: string; model?: string; effort?: string; color?: string };
  router
    .on("GET", "/api/tasks/:id/room", (_req, p, url) => json(rooms.state(p.id!, Number(url.searchParams.get("after") ?? 0), Number(url.searchParams.get("thread") ?? GENERAL) || GENERAL)))
    .on("GET", "/api/tasks/:id/room/status", (_req, p) => json(rooms.status(p.id!)))
    .on("PATCH", "/api/tasks/:id/room", async (req, p) => {
      const b = await body<{ name?: unknown; routing?: unknown; routingHarness?: unknown; routingModel?: unknown; routingFast?: unknown; routingRules?: unknown }>(req);
      if (b.routing !== undefined || b.routingHarness !== undefined || b.routingModel !== undefined || b.routingFast !== undefined || b.routingRules !== undefined)
        return json(
          rooms.setRouting(p.id!, {
            on: typeof b.routing === "boolean" ? b.routing : undefined,
            harness: b.routingHarness === undefined ? undefined : String(b.routingHarness ?? "") || null,
            model: b.routingModel === undefined ? undefined : String(b.routingModel ?? "") || null,
            fast: typeof b.routingFast === "boolean" ? b.routingFast : undefined,
            rules: b.routingRules === undefined ? undefined : String(b.routingRules ?? ""),
          }),
        );
      return json(rooms.rename(p.id!, String(b.name ?? "")));
    })
    .on("DELETE", "/api/tasks/:id/room/messages", (_req, p) => {
      rooms.clear(p.id!);
      return json({ cleared: true });
    })
    .on("POST", "/api/tasks/:id/room/messages", async (req, p) => {
      const b = await body<{ text: string; thread?: number; route?: boolean }>(req);
      return json(rooms.post(p.id!, b.text, Number(b.thread ?? GENERAL) || GENERAL, b.route !== false), 201);
    })
    .on("DELETE", "/api/tasks/:id/room/messages/:seq", (_req, p) => {
      rooms.deleteMessage(p.id!, Number(p.seq));
      return json({ removed: true });
    })
    // Threads: you open, change, close and reopen them, and mark what you read.
    .on("POST", "/api/tasks/:id/room/threads", async (req, p) => json(rooms.openThread(p.id!, await body<{ title?: string; description?: string; rules?: string }>(req)), 201))
    .on("PATCH", "/api/tasks/:id/room/threads/:no", async (req, p) => json(rooms.editThread(p.id!, Number(p.no), await body<{ title?: string; description?: string; rules?: string }>(req))))
    .on("POST", "/api/tasks/:id/room/threads/:no/close", async (req, p) => json(rooms.closeThread(p.id!, Number(p.no), (await body<{ conclusion?: string | null }>(req)).conclusion)))
    .on("POST", "/api/tasks/:id/room/threads/:no/reopen", (_req, p) => json(rooms.reopenThread(p.id!, Number(p.no))))
    .on("POST", "/api/tasks/:id/room/threads/:no/read", async (req, p) => {
      rooms.read(p.id!, Number(p.no), Number((await body<{ upto?: number }>(req)).upto ?? Number.MAX_SAFE_INTEGER));
      return json({ ok: true });
    })
    // Terminal tabs you add to the room (and take out).
    .on("POST", "/api/tasks/:id/room/members", async (req, p) => {
      const b = await body<{ terminalId?: string; handle?: string }>(req);
      return json(rooms.addTab(p.id!, String(b.terminalId ?? ""), b.handle), 201);
    })
    .on("PATCH", "/api/tasks/:id/room/members/:tid", async (req, p) => json(rooms.renameTab(p.id!, p.tid!, String((await body<{ handle?: string }>(req)).handle ?? ""))))
    .on("DELETE", "/api/tasks/:id/room/members/:tid", (_req, p) => {
      rooms.removeTab(p.id!, p.tid!);
      return json({ removed: true });
    })
    .on("PATCH", "/api/tasks/:id/room/messages/:seq", async (req, p) => json(rooms.pin(p.id!, Number(p.seq), Boolean((await body<{ pinned?: boolean }>(req)).pinned))))
    .on("POST", "/api/tasks/:id/room/agents", async (req, p) => json(rooms.addAgent(p.id!, await body<Profile>(req)), 201))
    .on("PATCH", "/api/tasks/:id/room/agents/:aid", async (req, p) => json(rooms.updateAgent(p.id!, p.aid!, await body<Profile>(req))))
    .on("DELETE", "/api/tasks/:id/room/agents/:aid", (_req, p) => {
      rooms.removeAgent(p.id!, p.aid!);
      return json({ removed: true });
    })
    .on("POST", "/api/tasks/:id/room/agents/:aid/fresh", (_req, p) => json(rooms.fresh(p.id!, p.aid!)))
    .on("POST", "/api/tasks/:id/room/agents/:aid/stop", (_req, p) => json(rooms.stop(p.id!, p.aid!)))
    .on("POST", "/api/tasks/:id/room/agents/:aid/continue", (_req, p) => json(rooms.continue(p.id!, p.aid!)))
    .on("POST", "/api/tasks/:id/room/questions/:qid", async (req, p) => json(rooms.answer(p.id!, p.qid!, (await body<{ answers?: Record<string, string> }>(req)).answers ?? {})))
    .on("POST", "/api/tasks/:id/room/agents/:aid/steer", async (req, p) => {
      const b = await body<{ text?: string; redirect?: boolean }>(req);
      return json(await rooms.steer(p.id!, p.aid!, String(b.text ?? ""), b.redirect === true));
    })
    .on("GET", "/api/tasks/:id/room/agents/:aid/events", (_req, p, url) => {
      const events = rooms.agentEvents(p.id!, p.aid!, Number(url.searchParams.get("after") ?? 0));
      // ?for=chat: as a chat shows them (finished turns folded), for the room's live turn.
      return json(url.searchParams.get("for") === "chat" ? forChat(events) : events);
    })
    // What a terminal tab in the room reads and posts (jin-task's room tools); refused until you add it.
    .on("GET", "/api/terminals/:id/room/threads", (_req, p) => {
      const { taskId, member } = rooms.tabMember(p.id!);
      return text(rooms.threadsText(taskId, tabReader(p.id!), member.handle));
    })
    .on("GET", "/api/terminals/:id/room/unread", (_req, p, url) => {
      const { taskId } = rooms.tabMember(p.id!);
      return text(rooms.unreadText(taskId, tabReader(p.id!), Number(url.searchParams.get("thread")) || undefined));
    })
    .on("GET", "/api/terminals/:id/room/recent", (_req, p, url) => {
      const { taskId } = rooms.tabMember(p.id!);
      return text(rooms.recentText(taskId, tabReader(p.id!), Number(url.searchParams.get("thread")) || GENERAL, Number(url.searchParams.get("n")) || undefined));
    })
    .on("GET", "/api/terminals/:id/room/search", (_req, p, url) => {
      const { taskId } = rooms.tabMember(p.id!);
      return text(rooms.searchText(taskId, tabReader(p.id!), url.searchParams.get("q") ?? "", url.searchParams.get("regex") === "1", Number(url.searchParams.get("thread")) || undefined));
    })
    .on("POST", "/api/terminals/:id/room/posts", async (req, p) => {
      const { taskId, member } = rooms.tabMember(p.id!);
      const b = await body<{ thread?: number; text?: string }>(req);
      const m = rooms.postAs(taskId, { id: tabReader(p.id!), name: member.name, handle: member.handle }, Number(b.thread) || GENERAL, String(b.text ?? ""));
      return text(rooms.postedText(m));
    })
    .on("POST", "/api/tasks/:id/room/requests/:seq", async (req, p) => {
      const { decision } = await body<{ decision: string }>(req);
      if (decision !== "approve" && decision !== "reject") throw new HttpError(400, "decision must be approve or reject");
      return json(rooms.decideRequest(p.id!, Number(p.seq), decision));
    })
    .on("POST", "/api/tasks/:id/room/approvals/:apid", async (req, p) => {
      const { decision } = await body<{ decision: string }>(req);
      if (decision !== "approve" && decision !== "reject") throw new HttpError(400, "decision must be approve or reject");
      return json(rooms.decide(p.id!, p.apid!, decision));
    });
}
