/**
 * The workspace bridge protocol, version 1: how jin talks to a bridge.
 *
 * A bridge is a program that knows one kind of workspace. jin runs it once per request:
 *
 *   <bridge> <command>       cwd: the workspace's root (the user's home for `describe`)
 *   stdin:  one JSON object, the request (Request & the command's own fields)
 *   stdout: one JSON object, the reply
 *   stderr: free text; for `start`, each line is shown live as the task's setup progress
 *   exit:   0 done · 64 (EX_USAGE) this command is not supported · anything else failed
 *
 * On failure the reply may be `{ "error": "..." }`; otherwise jin shows the end of stderr.
 *
 * Commands: `repos`, `tasks`, `start` and `remove` are required. `describe` and `brief` are
 * optional: a bridge lists the optional commands it has in describe's `commands`.
 *
 * Compatibility, both ways (FYI, the rules every change here must keep):
 * - Both sides ignore fields they do not know. New fields are optional, so they do not
 *   change the version: an older bridge leaves them out, an older jin ignores them.
 * - Replies are objects, never bare arrays, so a field can always be added next to the data.
 * - A new command is optional: jin calls it only when `describe` lists it, and a bridge
 *   that does not know a command exits 64.
 * - A change that breaks either side raises PROTOCOL. A bridge says which version it speaks
 *   in `describe`; jin refuses one newer than it knows, and keeps speaking the older ones.
 */

/** The version this file describes. */
export const PROTOCOL = 1;

/** The exit code for a command the bridge does not have. */
export const UNSUPPORTED = 64;

/** The commands jin may run. */
export type Command = "describe" | "repos" | "tasks" | "start" | "remove" | "brief";

/** The optional commands: a bridge lists the ones it has in Describe.commands. */
export type OptionalCommand = "brief";

/** A change to make, a review of pull requests, or a scratch experiment to throw away. */
export type TaskKind = "change" | "review" | "scratch";

/** The workspace a request is about. */
export interface WorkspaceRef {
  /** Its id in jin (the user may rename it; a bridge should not depend on it). */
  id: string;
  /** Its root folder, absolute. Also the command's working directory. */
  root: string;
}

/** Every request has these. `describe` has no workspace. */
export interface Request {
  /** The protocol version jin speaks (also in the JIN_BRIDGE_PROTOCOL environment variable). */
  protocol: number;
  workspace: WorkspaceRef;
}

// ---- describe (optional): what kind of workspace the bridge knows --------------------------

/** A kind of task, for jin's new-task form. */
export interface TaskKindSpec {
  id: TaskKind;
  label: string;
  /** jin numbers it (REV-/EXP-<month><day><n>); otherwise the user gives the id. */
  autoId: boolean;
  /** A hint for the id field, e.g. "ENG-123". */
  idHint?: string;
  /** Its id is an issue's id in the workspace's tracker. */
  idIsIssue?: boolean;
  /** Change types to choose from (feature, bug, ...). */
  types?: string[];
  /** It checks out pull requests: the start request then has `prs`, and no repos or slug to ask for. */
  prs?: boolean;
  /** One line for the form about how the workspace handles it. */
  note?: string;
}

export interface Describe {
  /** The protocol version the bridge speaks. Absent: 1. */
  protocol?: number;
  /** The kind's name, e.g. "Acme monorepo". Default: the bridge's file name. */
  label?: string;
  /** One line: what a workspace of this kind is. */
  description?: string;
  /** The optional commands it has. */
  commands?: OptionalCommand[];
  /** The kinds of task its workspaces run. Default: change only. */
  taskKinds?: TaskKindSpec[];
  /** The issue tracker its workspaces use unless one says otherwise ("linear", "github"). */
  tracker?: string;
  /** Its change tasks are named after their issue (the task's id is the issue's id). */
  taskIdIsIssue?: boolean;
}

// ---- repos: the workspace's repos ------------------------------------------------------------

export interface Repo {
  /** Its name in the workspace: what tasks list in `repos`. */
  name: string;
  /** Its folder, absolute. */
  path: string;
  /** The branch tasks start from. */
  branch?: string;
  description?: string;
  /** owner/name on GitHub, when it is there (jin matches pull requests by it). */
  github?: string;
}

export interface ReposReply {
  repos: Repo[];
}

// ---- tasks: the workspace's tasks, made by jin or not ------------------------------------------

/** A pull request a review task checks out. */
export interface ReviewedPR {
  repo: string;
  number: number;
  head?: string;
  title?: string;
  url?: string;
}

export interface Task {
  /** Unique in the workspace: letters, digits, ".", "_" and "-". */
  id: string;
  /** Its folder, absolute: where the agent starts. */
  root: string;
  /** The repos it works in. Default: none. */
  repos?: string[];
  /** Each repo's checkout. Default: <root>/<repo>. */
  dirs?: Record<string, string>;
  /** A short title. Default: the id. */
  slug?: string;
  /** Default: "change". */
  kind?: TaskKind;
  /** The change type (feature, bug, ...). */
  type?: string | null;
  branch?: string | null;
  /** ISO 8601. Default: when jin first saw it. */
  createdAt?: string;
  prs?: ReviewedPR[];
  /** The issue it is for, when the bridge knows it. */
  issue?: { tracker: string; id: string; url?: string | null } | null;
}

export interface TasksReply {
  tasks: Task[];
}

// ---- start: make a task ------------------------------------------------------------------------

export interface TaskSpec {
  id: string;
  kind: TaskKind;
  /** The change type, for a change. */
  type?: string;
  repos: string[];
  /** A short title (may be empty). */
  slug: string;
  /** A review's pull requests, as <repo>#<number>. */
  prs?: string[];
}

export interface StartRequest extends Request {
  task: TaskSpec;
  /** Also install what the task's repos need (the user may turn it off). */
  setup: boolean;
}

export interface StartReply {
  root: string;
  /** Each repo's checkout. Default: <root>/<repo>. */
  dirs?: Record<string, string>;
}

// ---- remove: remove a task ---------------------------------------------------------------------

export interface RemoveRequest extends Request {
  id: string;
  /** A scratch task thrown away whole: its uncommitted changes and branches too. */
  discard: boolean;
}

export type RemoveReply = Record<string, never>;

// ---- brief (optional): what an agent working in a task should know ------------------------------

export interface BriefRequest extends Request {
  task: { id: string; kind: TaskKind; root?: string; repos: string[] };
}

/** Each field a sentence or a few; jin puts its own rules around them. */
export interface Brief {
  /** Where the agent starts and what is there. */
  start: string;
  /** What else it may read for context, and what not to touch. */
  readable?: string;
  /** How to set up a repo or the stack when the work needs it running. */
  setup?: string;
  /** The workspace's own must-follow rules. */
  rules?: string[];
  /** The file the task's notes go in, when the workspace has one. */
  notes?: string;
}

/** A failed command's reply (optional: jin shows the end of stderr without it). */
export interface ErrorReply {
  error: string;
}
