"use server";
import { revalidatePath } from "next/cache";
import { currentMachine, daemon, daemonWsBase, homeMachine, thisMachineName, type Hook, type HooksStatus, type LiveStatus, type Machine, type HomeMoved, type HubView, type LoginStatus, type ListeningPort, type PortForward, type NotionConnection, type NotionLink, type NotionTarget, type SetupState, type ChatKind, type FileEntry, type JournalView, type JournalEntry, type PreContextPick, type NotificationKinds, type NotificationSettings, type PushDevices, type TaskPR, type Mention, type ChatRef, type ClaudeSettingsFile, type HarnessSettingsFile, type ChatSkill, type Doc, type DocAnchor, type DocFull, type DocSuggestion, type DocSummary, type DocThread, type DocVersion, type SessionEvent, type ModelChoices, type ModelInfo, type RunChoice, type Repo, type RepoDiff, type TaskKindSpec, type Session, type TaskJob, type TaskActivity, type TaskLink, type LinkConversation, type TerminalInfo, type AgentId, type MachineAgents, type RoomAgent, type RoomMessage, type RoomProfile, type RoomRouting, type RoomState, type RoomThread, type RoomMember, type Problem, type TrackerView, type PlaneView } from "@/lib/daemon";

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

// ---------------------------------------------------------------- approvals and feed (forms)

export async function decideApproval(form: FormData) {
  const id = text(form, "approvalId");
  const decision = text(form, "decision");
  if (decision !== "approve" && decision !== "reject") throw new Error("decision must be approve or reject");
  await daemon(`/api/approvals/${encodeURIComponent(id)}`, { method: "POST", json: { decision } });
  revalidatePath("/", "layout");
}

export async function collectGithub() {
  return failSafe(async () => {
    await daemon("/api/collect/github", { method: "POST" });
    revalidatePath("/", "layout");
  });
}

/** Snooze or dismiss feed items: one, or a whole thread (several itemId fields). */
export async function feedAction(form: FormData) {
  return failSafe(async () => {
    const ids = form.getAll("itemId").map(String).filter(Boolean);
    const action = text(form, "action");
    if (!ids.length) throw new Error("no feed items");
    const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await Promise.all(
      ids.map((raw) => {
        const id = encodeURIComponent(raw);
        if (action === "dismiss" || action === "done" || action === "reopen") return daemon(`/api/feed/${id}/${action}`, { method: "POST" });
        if (action === "snooze") return daemon(`/api/feed/${id}/snooze`, { method: "POST", json: { until } });
        throw new Error(`unknown feed action ${action}`);
      }),
    );
    revalidatePath("/", "layout");
  });
}

/** Link a desk thread to the task jin's triage suggested (the thread's link joins the task's). */
export async function linkFeedThread(form: FormData) {
  return failSafe(async () => {
    const taskId = text(form, "taskId");
    const url = text(form, "url");
    const machine = text(form, "machine");
    if (!taskId || !url) throw new Error("a task and a link are required");
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/links`, { method: "POST", json: { url }, machine: machine && machine !== "local" ? machine : undefined });
    revalidatePath("/", "layout");
  });
}

/** Done with, or later for, every item of a thread (the desk's Focus mode). */
export async function feedSet(ids: string[], action: "done" | "snooze") {
  return failSafe(async () => {
    const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await Promise.all(ids.map((id) => daemon(`/api/feed/${encodeURIComponent(id)}/${action}`, { method: "POST", ...(action === "snooze" ? { json: { until } } : {}) })));
    revalidatePath("/", "layout");
  });
}

/** A fresh start: everything still open from before `before` is done (kept, not deleted). */
export async function sweepFeed(before: string): Promise<number> {
  return failSafe(async () => {
    const r = await daemon<{ cleared: number }>("/api/feed/sweep", { method: "POST", json: { before } });
    revalidatePath("/", "layout");
    return r.cleared;
  });
}

// ---------------------------------------------------------------- chats

export async function createChat(kind: ChatKind, prompt: string, choice: RunChoice = {}): Promise<Session> {
  return failSafe(async () => {
    const s = await daemon<Session>("/api/chats", { method: "POST", json: { kind, prompt, ...choice } });
    revalidatePath("/", "layout");
    return s;
  });
}

export async function startTaskSession(taskId: string, prompt: string, choice: RunChoice = {}): Promise<Session> {
  return failSafe(async () => {
    const s = await daemon<Session>(`/api/tasks/${encodeURIComponent(taskId)}/sessions`, { method: "POST", json: { prompt, ...choice } });
    revalidatePath("/", "layout");
    return s;
  });
}

export async function sendMessage(sessionId: string, prompt: string, choice: RunChoice = {}): Promise<Session> {
  return failSafe(async () => {
    return daemon<Session>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, { method: "POST", json: { prompt, ...choice } });
  });
}

/** The models and effort levels the composer offers. */
/** The registry of harnesses and models: of the machine this page shows, of one named, or of the home (where jin's chats run). */
export async function modelChoices(at: { home?: boolean; machine?: string } = {}): Promise<ModelChoices> {
  return failSafe(async () => {
    const r = await daemon<ModelChoices & { models?: ModelInfo[] }>("/api/models", { machine: at.home ? homeMachine() : at.machine });
    if (r.harnesses) return r;
    // A jin from before it listed every harness's models: Claude's.
    return { harnesses: [{ id: "claude", label: "Claude Code", installed: true, version: null, problem: null, models: r.models ?? [] }], efforts: r.efforts, default: { harness: "claude", model: r.default.model } };
  });
}

export async function stopSession(sessionId: string): Promise<Session> {
  return failSafe(async () => {
    return daemon<Session>(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST" });
  });
}

/** A one-time ticket for the browser to open a websocket to the daemon. */
export async function streamTicket(sessionId: string): Promise<string> {
  return failSafe(async () => {
    const { ticket } = await daemon<{ ticket: string }>("/api/tickets", { method: "POST", json: { path: `/api/sessions/${sessionId}/stream` } });
    return ticket;
  });
}

// ---------------------------------------------------------------- terminals (shell and Claude Code)

export async function attachTicket(terminalId: string): Promise<string> {
  return failSafe(async () => {
    const { ticket } = await daemon<{ ticket: string }>("/api/tickets", { method: "POST", json: { path: `/api/terminals/${terminalId}/attach` } });
    return ticket;
  });
}

/** A machine's coding agents and its default (`machine`: another machine; else the page's own). */
export async function listAgents(machine?: string): Promise<MachineAgents | { error: string }> {
  try {
    return await daemon<MachineAgents>("/api/agents", { machine });
  } catch (err) {
    return fail(err);
  }
}

/** The agent new tabs on a machine start. */
export async function setDefaultAgent(id: AgentId, machine?: string): Promise<MachineAgents | { error: string }> {
  try {
    const r = await daemon<MachineAgents>("/api/agents/default", { method: "PUT", json: { id }, machine });
    revalidatePath("/", "layout");
    return r;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** `machine`: the task's machine, from a page that is not on it (the sidebar); else the page's own. */
export async function openTerminal(opts: { taskId?: string; kind: "shell" | "agent"; agent?: AgentId; prompt?: string; cols?: number; rows?: number; forkFrom?: string; machine?: string }): Promise<TerminalInfo> {
  return failSafe(async () => {
    const { machine, ...json } = opts;
    const t = await daemon<TerminalInfo>("/api/terminals", { method: "POST", json, machine });
    revalidatePath("/", "layout");
    return t;
  });
}

/** Start a tab's process again (after a daemon restart, Claude Code resumes its conversation). */
export async function startTerminal(id: string): Promise<TerminalInfo> {
  return failSafe(async () => {
    const t = await daemon<TerminalInfo>(`/api/terminals/${encodeURIComponent(id)}/start`, { method: "POST", json: {} });
    revalidatePath("/", "layout");
    return t;
  });
}

export async function closeTerminal(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/terminals/${encodeURIComponent(id)}`, { method: "DELETE" });
    revalidatePath("/", "layout");
  });
}

// ---------------------------------------------------------------- workspace pane

export async function listFiles(taskId: string, path: string): Promise<FileEntry[]> {
  return failSafe(async () => {
    return daemon<FileEntry[]>(`/api/tasks/${encodeURIComponent(taskId)}/files?path=${encodeURIComponent(path)}`);
  });
}

export async function readFile(taskId: string, path: string): Promise<{ content: string } | { error: string }> {
  try {
    return await daemon<{ content: string }>(`/api/tasks/${encodeURIComponent(taskId)}/file?path=${encodeURIComponent(path)}`);
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^GET \S+: /, "") : String(err) };
  }
}

export async function writeFile(taskId: string, path: string, content: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/file`, { method: "PUT", json: { path, content } });
  });
}

export async function getDiff(taskId: string): Promise<RepoDiff[]> {
  return failSafe(async () => {
    return daemon<RepoDiff[]>(`/api/tasks/${encodeURIComponent(taskId)}/diff`);
  });
}

// ---------------------------------------------------------------- bobby (PR reviews)

/** Open the PR's review in Bobby in your default browser, starting Bobby if it is not running. */
export async function openInBobby(pr: string): Promise<{ url: string } | { error: string }> {
  try {
    return await daemon<{ url: string }>("/api/bobby/open", { method: "POST", json: { pr, browser: true }, local: true });
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^POST \S+: /, "") : String(err) };
  }
}

// ---------------------------------------------------------------- new tasks

/** What an @ in a chat could mean (on the home: every machine's tasks, PRs, issues). */
export async function searchMentions(q: string): Promise<Mention[]> {
  return failSafe(async () => {
    return daemon<Mention[]>(`/api/mentions?q=${encodeURIComponent(q)}`, { timeoutMs: 12_000 });
  });
}

/** What a chat mentioned: PRs, tickets, tasks, Slack threads, Notion pages, links. */
export async function chatRefs(sessionId: string): Promise<ChatRef[]> {
  return failSafe(async () => {
    return daemon<ChatRef[]>(`/api/sessions/${encodeURIComponent(sessionId)}/refs`, { timeoutMs: 8_000 });
  });
}

/** A machine's workspaces, for the new-task form: each one's kind, the kinds of task it runs and its issue tracker (null: its tasks have no issues). The first is the default. */
export interface WorkspaceChoice {
  id: string;
  /** Its kind's name ("Git repo", a bridge's label). */
  label: string;
  root: string;
  kinds: TaskKindSpec[];
  tracker: TrackerView | null;
}

export async function taskWorkspaces(machine?: string): Promise<WorkspaceChoice[]> {
  return failSafe(async () => {
    const list = await daemon<{ id: string; label?: string; adapter: string; root: string; taskKinds?: TaskKindSpec[]; tracker?: TrackerView | null }[]>("/api/workspaces", { machine });
    // An older daemon has no label: its kind's id stands in.
    return list.map((w) => ({ id: w.id, label: w.label ?? w.adapter, root: w.root, kinds: w.taskKinds ?? [], tracker: w.tracker ?? null }));
  });
}

export async function listRepos(workspace?: string, machine?: string): Promise<Repo[]> {
  return failSafe(async () => {
    const ws = workspace ?? (await daemon<{ id: string }[]>("/api/workspaces", { machine }))[0]?.id;
    return ws ? daemon<Repo[]>(`/api/workspaces/${encodeURIComponent(ws)}/repos`, { machine }) : [];
  });
}

/** Create a task in the background; its page shows setup progress until it is ready. */
/** A title for a task given none: its issue's, else its first PR's (looked up on the home). */
export async function taskTitle(id: string, refs: string[] = []): Promise<{ title: string; from: "issue" | "pr" } | null> {
  const q = new URLSearchParams({ id });
  for (const r of refs) q.append("ref", r);
  return daemon<{ title: string; from: "issue" | "pr" } | null>(`/api/mentions/title?${q}`, { timeoutMs: 20_000 }).catch(() => null);
}

export async function startTaskJob(input: { id: string; kind?: "change" | "scratch"; type?: string; repos: string[]; slug: string; setup: boolean; prompt?: string; links?: string[]; machine?: string; /** The workspace it goes in (default: the machine's first). */ workspace?: string; /** Where the first prompt goes: a Claude Code session, or the task's agent room. */ startIn?: "claude" | "room" }): Promise<{ job: TaskJob } | { error: string }> {
  try {
    const { machine, ...json } = input;
    // A scratch task needs no title: the workspace numbers it, and it ties to no issue.
    if (json.kind !== "scratch" && !json.slug.trim()) {
      const found = await taskTitle(json.id, json.links);
      if (!found) return { error: `No title given, and none found for ${json.id} in its issue or a linked PR. Add a title.` };
      json.slug = found.title;
    }
    const job = await daemon<TaskJob>("/api/task-jobs", { method: "POST", json, machine });
    revalidatePath("/", "layout");
    return { job };
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^POST \S+: /, "") : String(err) };
  }
}

export async function getTaskJob(id: string): Promise<TaskJob> {
  return failSafe(async () => {
    return daemon<TaskJob>(`/api/task-jobs/${encodeURIComponent(id)}`);
  });
}

// ---------------------------------------------------------------- finder

/** Something a room message can tag, as the picker offers it: `insert` goes after the @. */
export interface RoomTag {
  kind: "pr" | "issue" | "task" | "doc" | "file";
  insert: string;
  label: string;
  hint: string | null;
}

/** What to offer after an @ in a task's room (besides its agents): its files, docs, and PRs, issues and tasks. */
export async function roomTagOptions(taskId: string, q: string): Promise<RoomTag[]> {
  const t = encodeURIComponent(taskId);
  const [files, docs, found] = await Promise.all([
    q ? daemon<{ path: string }[]>(`/api/tasks/${t}/find?q=${encodeURIComponent(q)}&limit=5`).catch(() => []) : Promise.resolve([]),
    daemon<DocSummary[]>(`/api/docs${q ? `?q=${encodeURIComponent(q)}` : ""}`).catch(() => [] as DocSummary[]),
    q ? daemon<Mention[]>(`/api/mentions?q=${encodeURIComponent(q)}`).catch(() => [] as Mention[]) : Promise.resolve([] as Mention[]),
  ]);
  const NOUN = { pr: "pull request", issue: "issue", task: "jin task" } as const;
  return [
    ...found.slice(0, 5).map((m): RoomTag => ({ kind: m.kind, insert: m.label, label: m.title ?? m.label, hint: [m.kind === "issue" && m.noun ? m.noun : NOUN[m.kind], m.label, m.state].filter(Boolean).join(" · ") })),
    ...docs.slice(0, 4).map((d): RoomTag => ({ kind: "doc", insert: `doc:${d.id}`, label: d.title || "Untitled", hint: "jin doc" })),
    ...files.map((f): RoomTag => ({ kind: "file", insert: `file:${f.path}`, label: f.path.split("/").pop() ?? f.path, hint: f.path })),
  ];
}

/** Wrap up a task (a review, a scratch task, work you stopped): jin keeps what it learned, nothing else. */
export async function wrapUpTask(taskId: string, machine?: string): Promise<{ chatId: string } | { error: string }> {
  try {
    return await daemon<{ chatId: string }>(`/api/tasks/${encodeURIComponent(taskId)}/wrap-up`, { method: "POST", ...(machine ? { machine } : {}) });
  } catch (err) {
    return fail(err);
  }
}

/** Long-term memory (on the home): kept rows newest first, or found by words; within a workspace when given. */
export async function listMemory(q?: string, workspace?: string): Promise<JournalEntry[]> {
  return failSafe(async () => {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (workspace) qs.set("workspace", workspace);
    return daemon<JournalEntry[]>(`/api/memory${qs.size ? `?${qs}` : ""}`);
  });
}

/** Reword a kept row, or forget it. */
export async function editMemory(id: string, change: { text?: string; forget?: boolean }): Promise<JournalEntry> {
  return failSafe(async () => daemon<JournalEntry>(`/api/memory/${encodeURIComponent(id)}`, { method: "PATCH", json: change }));
}

/** A task's pre-context; refresh (jin picks again) or remove a pick. */
export async function getPreContext(taskId: string): Promise<{ picks: PreContextPick[] }> {
  return failSafe(async () => daemon<{ picks: PreContextPick[] }>(`/api/tasks/${encodeURIComponent(taskId)}/pre-context`));
}
export async function refreshPreContext(taskId: string): Promise<{ picks: PreContextPick[] }> {
  return failSafe(async () => daemon<{ picks: PreContextPick[] }>(`/api/tasks/${encodeURIComponent(taskId)}/pre-context/refresh`, { method: "POST" }));
}
export async function addPreContext(taskId: string, memoryId: string): Promise<{ picks: PreContextPick[] }> {
  return failSafe(async () => daemon<{ picks: PreContextPick[] }>(`/api/tasks/${encodeURIComponent(taskId)}/pre-context`, { method: "POST", json: { memoryId } }));
}
export async function removePreContext(taskId: string, memoryId: string): Promise<{ picks: PreContextPick[] }> {
  return failSafe(async () => daemon<{ picks: PreContextPick[] }>(`/api/tasks/${encodeURIComponent(taskId)}/pre-context/${encodeURIComponent(memoryId)}`, { method: "DELETE" }));
}

export async function findFiles(taskId: string, q: string): Promise<{ path: string }[]> {
  return failSafe(async () => {
    return daemon<{ path: string }[]>(`/api/tasks/${encodeURIComponent(taskId)}/find?q=${encodeURIComponent(q)}&limit=40`);
  });
}

export async function searchFiles(taskId: string, q: string): Promise<{ path: string; line: number; text: string }[]> {
  return failSafe(async () => {
    return daemon<{ path: string; line: number; text: string }[]>(`/api/tasks/${encodeURIComponent(taskId)}/grep?q=${encodeURIComponent(q)}&limit=120`);
  });
}

// ---------------------------------------------------------------- context menus: rename, archive, remove

export async function updateTask(id: string, patch: { title?: string | null; archived?: boolean }, machine?: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", json: patch, machine });
    revalidatePath("/", "layout");
  });
}

/** Remove a task with the workspace's own tooling. */
/** Remove a task's checkouts; `discard` (scratch tasks) throws it away whole, unsaved work and its branch included. */
export async function removeTask(id: string, machine?: string, discard = false): Promise<{ ok: true } | { error: string }> {
  try {
    await daemon(`/api/tasks/${encodeURIComponent(id)}${discard ? "?discard=1" : ""}`, { method: "DELETE", machine });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^DELETE \S+: /, "") : String(err) };
  }
}

export async function revealTask(id: string, machine?: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/tasks/${encodeURIComponent(id)}/reveal`, { method: "POST", machine });
  });
}

export async function updateSession(id: string, patch: { title?: string; archived?: boolean }): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", json: patch });
    revalidatePath("/", "layout");
  });
}

export async function deleteSession(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    revalidatePath("/", "layout");
  });
}

export async function updateTerminal(id: string, patch: { title?: string; archived?: boolean }): Promise<TerminalInfo> {
  return failSafe(async () => {
    const t = await daemon<TerminalInfo>(`/api/terminals/${encodeURIComponent(id)}`, { method: "PATCH", json: patch });
    revalidatePath("/", "layout");
    return t;
  });
}

export async function restartTerminal(id: string): Promise<TerminalInfo> {
  return failSafe(async () => {
    const t = await daemon<TerminalInfo>(`/api/terminals/${encodeURIComponent(id)}/restart`, { method: "POST", json: {} });
    revalidatePath("/", "layout");
    return t;
  });
}

export async function archivedTerminals(taskId: string): Promise<TerminalInfo[]> {
  return failSafe(async () => {
    return daemon<TerminalInfo[]>(`/api/terminals?task=${encodeURIComponent(taskId)}&archived=1`);
  });
}

export async function archivedChats(kind: string): Promise<Session[]> {
  return failSafe(async () => {
    return daemon<Session[]>(`/api/sessions?kind=${encodeURIComponent(kind)}&archived=1`);
  });
}

// ---------------------------------------------------------------- notifications

export async function setNotifications(s: NotificationSettings): Promise<NotificationSettings> {
  return failSafe(async () => {
    return daemon<NotificationSettings>("/api/notifications", { method: "PATCH", json: s });
  });
}

export async function testNotification(): Promise<{ sent: boolean; skipped: string | null }> {
  return failSafe(async () => {
    return daemon("/api/notifications/test", { method: "POST" });
  });
}

export async function reportPresence(p: { path: string; chat: string | null; terminal: string | null; terminals?: string[]; focused: boolean }): Promise<void> {
  // To the home (its notices) and, with a home set, to this machine too (its own Claude Code sessions).
  // A machine that is not answering misses it: the page says so elsewhere, and reports again as you move.
  await Promise.all([daemon("/api/presence", { method: "POST", json: p }).catch(() => {}), homeMachine() !== "local" ? daemon("/api/presence", { method: "POST", json: p, machine: "local" }).catch(() => {}) : null]);
}

// ---------------------------------------------------------------- pull requests attached to tasks

export async function attachTaskPr(taskId: string, url: string): Promise<TaskPR | { error: string }> {
  try {
    const pr = await daemon<TaskPR>(`/api/tasks/${encodeURIComponent(taskId)}/prs`, { method: "POST", json: { url } });
    revalidatePath("/", "layout");
    return pr;
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^POST \S+: /, "") : String(err) };
  }
}

export async function detachTaskPr(taskId: string, url: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/prs`, { method: "DELETE", json: { url } });
    revalidatePath("/", "layout");
  });
}

export async function refreshTaskPrs(taskId: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/prs/refresh`, { method: "POST" });
    revalidatePath("/", "layout");
  });
}

// ---------------------------------------------------------------- remote machines (this machine's daemon)

/**
 * Every action that would throw instead returns its failure as a value (lib/actions throws it
 * again in the browser, message intact): in production Next strips a thrown error's message
 * before it reaches the browser, and "something failed" helps nobody.
 */
async function failSafe<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    // Next's own control flow (redirect, notFound) is not a failure.
    if (err && typeof err === "object" && "digest" in err && /^NEXT_/.test(String((err as { digest?: unknown }).digest))) throw err;
    const message = err instanceof Error ? err.message.replace(/^\w+ \S+: /, "") : String(err);
    console.error(`action failed: ${message}`);
    return { jinError: message } as T;
  }
}

const fail = (err: unknown) => ({ error: err instanceof Error ? err.message.replace(/^\w+ \S+: /, "") : String(err) });
const machinePath = (id: string, rest = "") => `/api/machines/${encodeURIComponent(id)}${rest}`;

export async function listMachines(): Promise<Machine[]> {
  return failSafe(async () => {
    return daemon<Machine[]>("/api/machines", { local: true });
  });
}

export async function getMachine(id: string): Promise<Machine> {
  return failSafe(async () => {
    return daemon<Machine>(machinePath(id), { local: true });
  });
}

/** Add a machine by the host you'd type after `ssh`; onboarding starts at once. */
export async function addMachine(host: string, label?: string): Promise<Machine | { error: string }> {
  try {
    const m = await daemon<Machine>("/api/machines", { method: "POST", json: { host, label }, local: true });
    revalidatePath("/", "layout");
    return m;
  } catch (err) {
    return fail(err);
  }
}

/** Run onboarding again: also updates jin's daemon there to this jin's commit. */
/** Call another machine something you remember (this jin's name for it). */
export async function renameMachine(id: string, name: string | null): Promise<{ error?: string }> {
  try {
    await daemon(machinePath(id, "/name"), { method: "PUT", json: { name }, local: true });
    return {};
  } catch (err) {
    return fail(err);
  }
}

/** Name this machine (null: "This machine" again). */
export async function nameThisMachine(name: string | null): Promise<{ error?: string }> {
  try {
    await daemon("/api/name", { method: "PUT", json: { name }, local: true });
    return {};
  } catch (err) {
    return fail(err);
  }
}

export async function rerunMachineSetup(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, "/setup"), { method: "POST", local: true });
  });
}

export async function checkMachineAuth(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, "/auth"), { method: "POST", local: true });
  });
}

export async function startMachineSignIn(id: string, tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, `/auth/${tool}`), { method: "POST", local: true });
  });
}

/** Install a missing tool on a machine (gh, Claude Code, a workspace's tool); its sign-in row follows it. */
export async function installMachineTool(id: string, tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, `/auth/${tool}/install`), { method: "POST", local: true });
  });
}

export async function cancelMachineSignIn(id: string, tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, `/auth/${tool}`), { method: "DELETE", local: true });
  });
}

export async function submitMachineSignInCode(id: string, tool: string, code: string): Promise<{ error: string } | null> {
  try {
    await daemon(machinePath(id, `/auth/${tool}/code`), { method: "POST", json: { code }, local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** Set a tool's token on the machine instead of signing in (a tool that takes one, e.g. Doppler for cws). */
export async function setMachineToolToken(id: string, tool: string, token: string): Promise<{ error: string } | null> {
  try {
    await daemon(machinePath(id, `/auth/${encodeURIComponent(tool)}/token`), { method: "POST", json: { token }, local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** Look again for workspaces on the machine. */
export async function detectMachineWorkspaces(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id, "/workspaces/detect"), { method: "POST", local: true });
  });
}

export async function setupMachineWorkspace(id: string, opts: { provider: string; path?: string; source?: string }): Promise<{ error: string } | null> {
  try {
    await daemon(machinePath(id, "/workspace"), { method: "POST", json: { provider: opts.provider, path: opts.path || undefined, source: opts.source || undefined }, local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** What listens on a remote machine (to offer forwarding it). */
export async function listListening(id: string): Promise<ListeningPort[] | { error: string }> {
  try {
    return await daemon<ListeningPort[]>(machinePath(id, "/listening"), { local: true });
  } catch (err) {
    return fail(err);
  }
}

/** Reach a port of a remote machine on this one: the same port here when free, else `localPort` or the next free one. */
export async function addPortForward(id: string, o: { remotePort: number; localPort?: number | null; label?: string | null }): Promise<PortForward | { error: string }> {
  try {
    return await daemon<PortForward>(machinePath(id, "/forwards"), { method: "POST", json: o, local: true });
  } catch (err) {
    return fail(err);
  }
}

export async function removePortForward(id: string, remotePort: number): Promise<{ error: string } | null> {
  try {
    await daemon(machinePath(id, `/forwards/${remotePort}`), { method: "DELETE", local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** The kill switch: isolate a machine you think is compromised (its access revoked, nothing asked of it until cleared). */
export async function isolateMachine(id: string): Promise<Machine | { error: string }> {
  try {
    const m = await daemon<Machine>(machinePath(id, "/isolate"), { method: "POST", local: true, timeoutMs: 120_000 });
    revalidatePath("/", "layout");
    return m;
  } catch (err) {
    return fail(err);
  }
}

/** Clear a machine's isolation, once it is checked or rebuilt. */
export async function clearMachineIsolation(id: string): Promise<Machine | null | { error: string }> {
  try {
    const m = await daemon<Machine | null>(machinePath(id, "/clear-isolation"), { method: "POST", local: true });
    revalidatePath("/", "layout");
    return m;
  } catch (err) {
    return fail(err);
  }
}

export async function removeMachine(id: string): Promise<void> {
  return failSafe(async () => {
    await daemon(machinePath(id), { method: "DELETE", local: true });
    revalidatePath("/", "layout");
  });
}


// ---------------------------------------------------------------- first-run setup (this machine's daemon)

export async function getSetup(): Promise<SetupState> {
  return failSafe(async () => {
    return daemon<SetupState>("/api/setup", { local: true });
  });
}

/** This machine's jin: its version and system line, for its page in Machines. */
export async function getLocalStatus(): Promise<{ version: string | null; system: string | null; name: string | null } | { error: string }> {
  try {
    const s = await daemon<{ version?: string | null; system?: string | null; name?: string | null }>("/api/status", { local: true });
    return { version: s.version ?? null, system: s.system ?? null, name: s.name ?? null };
  } catch (err) {
    return fail(err);
  }
}

export async function checkSetupAuth(): Promise<void> {
  return failSafe(async () => {
    await daemon("/api/setup/auth", { method: "POST", local: true });
  });
}

export async function startSetupSignIn(tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/setup/auth/${tool}`, { method: "POST", local: true });
  });
}

/** Install a missing tool on this machine; its sign-in row follows it. */
export async function installSetupTool(tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/setup/auth/${tool}/install`, { method: "POST", local: true });
  });
}

export async function cancelSetupSignIn(tool: string): Promise<void> {
  return failSafe(async () => {
    await daemon(`/api/setup/auth/${tool}`, { method: "DELETE", local: true });
  });
}

export async function submitSetupSignInCode(tool: string, code: string): Promise<{ error: string } | null> {
  try {
    await daemon(`/api/setup/auth/${tool}/code`, { method: "POST", json: { code }, local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

export async function adoptSetupWorkspace(path: string, provider?: string): Promise<{ error: string } | null> {
  try {
    await daemon("/api/setup/workspace", { method: "POST", json: { path, provider }, local: true });
    revalidatePath("/", "layout");
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** A machine's daemon: this one ("local"), or a remote machine's through its tunnel. */
const onMachine = (machine: string) => (machine === "local" ? { local: true } : { machine });

/** The workspaces and git repos jin uses on a machine. */
export async function listWorkspaces(machine: string): Promise<{ id: string; root: string; adapter: string; tracker?: TrackerView | null }[] | { error: string }> {
  try {
    return await daemon<{ id: string; root: string; adapter: string; tracker?: TrackerView | null }[]>("/api/workspaces", onMachine(machine));
  } catch (err) {
    return fail(err);
  }
}

/** A workspace's repos (a git repo is its own one). */
export async function workspaceRepos(machine: string, id: string): Promise<Repo[] | { error: string }> {
  try {
    return await daemon<Repo[]>(`/api/workspaces/${encodeURIComponent(id)}/repos`, onMachine(machine));
  } catch (err) {
    return fail(err);
  }
}

/** Where a workspace's tasks get their issues: a tracker's id, or "none". */
export async function setWorkspaceTracker(machine: string, id: string, tracker: string): Promise<{ error: string } | null> {
  try {
    await daemon(`/api/setup/workspace/${encodeURIComponent(id)}/tracker`, { method: "PUT", json: { tracker }, ...onMachine(machine) });
    revalidatePath("/", "layout");
    return null;
  } catch (err) {
    return fail(err);
  }
}

/** A machine's connection to Plane (never its key). */
export async function getPlane(machine: string): Promise<PlaneView | { error: string }> {
  try {
    return await daemon<PlaneView>("/api/plane", onMachine(machine));
  } catch (err) {
    return fail(err);
  }
}

/** Connect a machine to Plane (its address, workspace and a personal access token; an empty token keeps the one kept). */
export async function connectPlane(machine: string, input: { url: string; workspace: string; apiKey: string }): Promise<(PlaneView & { account: string }) | { error: string }> {
  try {
    return await daemon<PlaneView & { account: string }>("/api/plane", { method: "PUT", json: input, ...onMachine(machine) });
  } catch (err) {
    return fail(err);
  }
}

export async function disconnectPlane(machine: string): Promise<PlaneView | { error: string }> {
  try {
    return await daemon<PlaneView>("/api/plane", { method: "DELETE", ...onMachine(machine) });
  } catch (err) {
    return fail(err);
  }
}

/** Stop using a workspace on a machine: jin forgets it, its files stay. */
export async function forgetWorkspace(machine: string, id: string): Promise<{ error: string } | null> {
  try {
    await daemon(`/api/setup/workspace/${encodeURIComponent(id)}`, { method: "DELETE", ...onMachine(machine) });
    if (machine !== "local") await daemon(machinePath(machine, "/workspaces/detect"), { method: "POST", local: true }).catch(() => {});
    revalidatePath("/", "layout");
    return null;
  } catch (err) {
    return fail(err);
  }
}

export async function installSetupWorkspace(provider: string, source?: string): Promise<{ error: string } | null> {
  try {
    await daemon("/api/setup/install", { method: "POST", json: { provider, source: source || undefined }, local: true });
    return null;
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- refresh

/**
 * A fingerprint of what the app shows, from the machine it shows and every other connected
 * machine (for the sidebar): the page re-renders only when it changes. A machine whose jin
 * predates /api/stamp counts as changed every 15 seconds.
 */
export async function changeStamp(): Promise<string> {
  const machines = await daemon<Machine[]>("/api/machines", { local: true }).catch(() => [] as Machine[]);
  const ids = ["local", ...machines.filter((m) => m.connected).map((m) => m.id)];
  const parts = await Promise.all(
    ids.map((id) =>
      daemon<{ stamp: string }>("/api/stamp", { machine: id, timeoutMs: 1500 })
        .then((r) => `${id}:${r.stamp}`)
        .catch(() => `${id}:?${Math.floor(Date.now() / 15_000)}`),
    ),
  );
  return [current(), ...parts].join("|");
  function current() {
    return machines.map((m) => `${m.id}${m.connected ? "+" : "-"}${m.busy ? "*" : ""}`).join(",");
  }
}

// ---------------------------------------------------------------- home (the always-on hub)

/** Use a machine as this jin's home: chats, desks, feed and approvals live there; this machine attaches to it. */
/** Make a machine jin's home, or stop (the home comes back here): what the home holds moves first. */
/** Move jin's home (force: the current home is gone; go on without it, with what this machine still holds). */
export async function setMachineHome(id: string, home: boolean, force = false): Promise<{ moved: HomeMoved | null } | { error: string }> {
  try {
    const r = await daemon<{ moved: HomeMoved | null }>(machinePath(id, "/home"), { method: "POST", json: { home, force }, local: true, timeoutMs: 600_000 });
    revalidatePath("/", "layout");
    return { moved: r.moved };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- the sign-in from other devices

/** Asked from this jin's own pages on loopback only: whoever is signed in from elsewhere cannot enrol their own authenticator, or turn the sign-in off. */
async function fromHere(): Promise<boolean> {
  const { isLoopback } = await import("@/gate");
  return isLoopback((await (await import("next/headers")).headers()).get("host"));
}
const notHere = { error: "Set this up from jin on your Mac (it cannot be changed from another device)." };

export async function loginStatus(): Promise<LoginStatus | { error: string }> {
  try {
    return await daemon<LoginStatus>("/api/login");
  } catch (err) {
    return fail(err);
  }
}

export async function signOutEverywhere(): Promise<{ ok: true } | { error: string }> {
  try {
    return await daemon<{ ok: true }>("/api/login/sign-out-everywhere", { method: "POST" });
  } catch (err) {
    return fail(err);
  }
}

/** What waits for jin on your Mac to approve at the home's address: sign-ins and claims (none from another device). */
export async function pendingApprovals(): Promise<{ requests: Approval[]; claims: Approval[] } | { error: string }> {
  if (!(await fromHere())) return notHere;
  try {
    const { describe } = await import("@/lib/login");
    const s = await daemon<LoginStatus>("/api/login");
    const at = (x: { at: string }) => Date.parse(x.at);
    return {
      requests: (s.requests ?? []).map((r) => ({ id: r.id, at: at(r), device: describe(r.agent), source: r.source, words: r.words })),
      claims: (s.claims ?? []).map((c) => ({ id: c.id, at: at(c), device: c.device, source: c.source, words: c.words })),
    };
  } catch (err) {
    return fail(err);
  }
}
export interface Approval {
  id: string;
  at: number;
  device: string;
  source: string;
  words: string;
}

/** Approve or deny a sign-in waiting at the home's address: from this jin's own pages only. */
export async function decideSignIn(id: string, approve: boolean): Promise<{ ok: true } | { error: string }> {
  if (!(await fromHere())) return notHere;
  try {
    return await daemon<{ ok: true }>(`/api/login/requests/${encodeURIComponent(id)}`, { method: "POST", json: { approve } });
  } catch (err) {
    return fail(err);
  }
}

/** Approve or deny a claim made at the home's address (a new password or authenticator): from this jin's own pages only. */
export async function decideClaim(id: string, approve: boolean): Promise<{ ok: true } | { error: string }> {
  if (!(await fromHere())) return notHere;
  try {
    return await daemon<{ ok: true }>("/api/login/claim/decide", { method: "POST", json: { id, approve } });
  } catch (err) {
    return fail(err);
  }
}

/** Sign one device out (it signs in again with the password and a code). */
export async function signOutDevice(id: string): Promise<{ ok: true } | { error: string }> {
  try {
    return await daemon<{ ok: true }>(`/api/login/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

/** Turn the sign-in off: jin is then not opened from another device at all. */
export async function turnOffLogin(): Promise<{ enrolled: false } | { error: string }> {
  if (!(await fromHere())) return notHere;
  try {
    return await daemon<{ enrolled: false }>("/api/login", { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

/** The hub setting for this jin's home: whether it reaches your machines itself, and which it reaches. */
export async function getHub(id: string): Promise<HubView | { error: string }> {
  try {
    return await daemon<HubView>(machinePath(id, "/hub"), { local: true });
  } catch (err) {
    return fail(err);
  }
}

/** Turn the hub setting on (the home's key goes on every machine, the home takes them) or off (all of it undone). */
export async function setHub(id: string, on: boolean): Promise<HubView | { error: string }> {
  try {
    return await daemon<HubView>(machinePath(id, "/hub"), { method: "PUT", json: { on }, local: true, timeoutMs: 180_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Open jin from the web at an address of yours (its web app then runs on the home), or stop (null). From this jin's own pages only, as the sign-in is. */
export async function setWeb(id: string, address: string | null): Promise<Machine | { error: string }> {
  if (!(await fromHere())) return notHere;
  try {
    return await daemon<Machine>(machinePath(id, "/web"), { method: "PUT", json: { address }, local: true, timeoutMs: 60_000 });
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- live events (Composio, on the home)

export async function getLive(): Promise<LiveStatus> {
  return failSafe(async () => {
    return daemon<LiveStatus>("/api/composio");
  });
}

/** Install the composio CLI on the home (Composio's own installer). */
export async function liveInstall(): Promise<{ installed: boolean } | { error: string }> {
  try {
    return await daemon<{ installed: boolean }>("/api/composio/install", { method: "POST", timeoutMs: 330_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Sign in to Composio on the home; `switchAccount` replaces the account signed in now. */
export async function liveLogin(switchAccount = false): Promise<{ url: string } | { error: string }> {
  try {
    return await daemon<{ url: string }>("/api/composio/login", { method: "POST", json: switchAccount ? { switch: true } : {} });
  } catch (err) {
    return fail(err);
  }
}

/** Stop waiting for a Composio sign-in (when switching accounts, the old one comes back). */
export async function liveCancelLogin(): Promise<{ ok: true } | { error: string }> {
  try {
    return await daemon<{ ok: true }>("/api/composio/login/cancel", { method: "POST" });
  } catch (err) {
    return fail(err);
  }
}

export async function liveProjects(): Promise<{ orgId: string; org: string; projects: { id: string; name: string }[] }[] | { error: string }> {
  try {
    return await daemon("/api/composio/projects");
  } catch (err) {
    return fail(err);
  }
}

export async function liveUseProject(orgId: string, projectId: string, name: string, userId?: string): Promise<{ error: string } | null> {
  try {
    await daemon("/api/composio/project", { method: "POST", json: { orgId, projectId, name, userId } });
    return null;
  } catch (err) {
    return fail(err);
  }
}

export async function liveConnect(toolkit: string): Promise<{ url: string } | { error: string }> {
  try {
    return await daemon<{ url: string }>(`/api/composio/connect/${toolkit}`, { method: "POST" });
  } catch (err) {
    return fail(err);
  }
}

export async function liveSetEvent(kind: string, on: boolean, linearTeams?: string[]): Promise<{ error: string } | null> {
  try {
    await daemon(`/api/composio/events/${kind}`, { method: "POST", json: { on, linearTeams } });
    return null;
  } catch (err) {
    return fail(err);
  }
}

export async function liveLinearTeams(): Promise<{ id: string; name: string; key: string | null }[] | { error: string }> {
  try {
    return await daemon("/api/composio/linear-teams");
  } catch (err) {
    return fail(err);
  }
}

export async function liveListener(on: boolean): Promise<void> {
  return failSafe(async () => {
    await daemon("/api/composio/listener", { method: "POST", json: { on } });
  });
}

// ---------------------------------------------------------------- hooks (on the home)

export async function getHooks(): Promise<HooksStatus> {
  return failSafe(async () => {
    return daemon<HooksStatus>("/api/event-hooks");
  });
}

export async function saveHook(h: Partial<Hook>): Promise<Hook | { error: string }> {
  try {
    return h.id ? await daemon<Hook>(`/api/event-hooks/${encodeURIComponent(h.id)}`, { method: "PATCH", json: h }) : await daemon<Hook>("/api/event-hooks", { method: "POST", json: h });
  } catch (err) {
    return fail(err);
  }
}

export async function deleteHook(id: string): Promise<{ removed: boolean } | { error: string }> {
  try {
    return await daemon<{ removed: boolean }>(`/api/event-hooks/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- skills (on the home)

export async function getSkill(name: string): Promise<{ name: string; body: string; tags: string[] } | { error: string }> {
  try {
    return await daemon<{ name: string; body: string; tags: string[] }>(`/api/skills/${encodeURIComponent(name)}`);
  } catch (err) {
    return fail(err);
  }
}

export async function saveSkill(name: string, patch: { body?: string; tags?: string[] }): Promise<{ name: string; body: string; tags: string[] } | { error: string }> {
  try {
    const r = await daemon<{ name: string; body: string; tags: string[] }>(`/api/skills/${encodeURIComponent(name)}`, { method: "PUT", json: patch });
    revalidatePath("/skills");
    return r;
  } catch (err) {
    return fail(err);
  }
}

export async function deleteSkill(name: string): Promise<{ removed: boolean } | { error: string }> {
  try {
    const r = await daemon<{ removed: boolean }>(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" });
    revalidatePath("/skills");
    return r;
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- what a task follows

export async function getActivity(taskId: string): Promise<TaskActivity | { error: string }> {
  try {
    return await daemon<TaskActivity>(`/api/tasks/${encodeURIComponent(taskId)}/activity`);
  } catch (err) {
    return fail(err);
  }
}

/** A Linear issue's key → its id (its threads are read and answered on the home, where Composio is signed in). */
const linearOf = (key: string) => /^linear:(.+)$/.exec(key)?.[1] ?? null;
const task = (taskId: string) => `/api/tasks/${encodeURIComponent(taskId)}`;

/** The conversation on one of a task's links, read when it is opened: null when jin reads none for its kind. */
export async function linkConversation(taskId: string, key: string): Promise<{ conversation: LinkConversation | null } | { error: string }> {
  try {
    const linear = linearOf(key);
    if (linear) return { conversation: await daemon<LinkConversation>(`/api/composio/linear-threads?id=${encodeURIComponent(linear)}`, { timeoutMs: 30_000 }) };
    return await daemon<{ conversation: LinkConversation | null }>(`${task(taskId)}/comments?key=${encodeURIComponent(key)}`, { timeoutMs: 30_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Resolve or unresolve a thread on a link, as you (gh; your Linear connection). */
export async function resolveLinkThread(taskId: string, key: string, thread: string, resolved: boolean): Promise<{ ok: true } | { error: string }> {
  try {
    if (linearOf(key)) return await daemon<{ ok: true }>("/api/composio/linear-threads/resolve", { method: "POST", json: { comment: thread, resolved }, timeoutMs: 30_000 });
    return await daemon<{ ok: true }>(`${task(taskId)}/comments/resolve`, { method: "POST", json: { key, thread, resolved }, timeoutMs: 30_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Reply to a thread on a link, as you: into a review or Linear thread, or (a conversation comment) as a new comment quoting it. */
export async function replyLinkThread(taskId: string, key: string, r: { thread: string; kind: "thread" | "comment"; body: string; subject: string | null; to: { by: string; text: string } | null }): Promise<{ ok: true } | { error: string }> {
  try {
    if (linearOf(key)) return await daemon<{ ok: true }>("/api/composio/linear-threads/reply", { method: "POST", json: { issue: r.subject, parent: r.thread, body: r.body }, timeoutMs: 30_000 });
    return await daemon<{ ok: true }>(`${task(taskId)}/comments/reply`, { method: "POST", json: { key, ...r }, timeoutMs: 30_000 });
  } catch (err) {
    return fail(err);
  }
}

export async function addTaskLink(taskId: string, url: string, machine?: string): Promise<TaskLink | { error: string }> {
  try {
    return await daemon<TaskLink>(`/api/tasks/${encodeURIComponent(taskId)}/links`, { method: "POST", json: { url }, machine });
  } catch (err) {
    return fail(err);
  }
}

export async function removeTaskLink(taskId: string, key: string, machine?: string): Promise<{ removed: boolean } | { error: string }> {
  try {
    return await daemon<{ removed: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/links?key=${encodeURIComponent(key)}`, { method: "DELETE", machine });
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- reviewing PRs as tasks

/** A review task for these PRs (links or <repo>#<n>) on this machine, or the one already reviewing them. */
/** A review task for these PRs; `workspace` unset: the machine's workspace that has their repos. */
export async function startReview(prs: string[], prompt?: string, setup?: boolean, links?: string[], machine?: string, workspace?: string): Promise<{ taskId: string; existing: boolean } | { error: string }> {
  try {
    const r = await daemon<{ taskId: string; existing: boolean }>("/api/reviews", { method: "POST", json: { prs, prompt, setup, links, workspace }, machine });
    revalidatePath("/", "layout");
    return r;
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- what notifies (on the home)

export async function getNotificationKinds(): Promise<NotificationKinds[]> {
  return failSafe(async () => {
    return daemon<NotificationKinds[]>("/api/notifications/kinds");
  });
}

/** Your phones: the push key and the devices kept (on the home, or this Mac without one). */
export async function getPushDevices(): Promise<PushDevices | { error: string }> {
  try {
    return await daemon<PushDevices>("/api/notifications/push");
  } catch (err) {
    return fail(err);
  }
}

/** Keep this device's push subscription (PushSubscription.toJSON()), from the address it was made at. */
export async function addPushDevice(subscription: { endpoint?: string; keys?: Record<string, string> }, label: string, origin: string): Promise<PushDevices | { error: string }> {
  try {
    return await daemon<PushDevices>("/api/notifications/push", { method: "POST", json: { subscription, label, origin } });
  } catch (err) {
    return fail(err);
  }
}

export async function removePushDevice(id: string): Promise<PushDevices | { error: string }> {
  try {
    return await daemon<PushDevices>(`/api/notifications/push/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

export async function chooseNotificationKinds(app: string, kinds: string[]): Promise<NotificationKinds[] | { error: string }> {
  try {
    await daemon<NotificationSettings>("/api/notifications", { method: "PATCH", json: { sources: { [app]: kinds } } });
    return await daemon<NotificationKinds[]>("/api/notifications/kinds");
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------- work journal (the task's machine)

/** The task's journal, or why it cannot be shown (an error thrown here would reach the page as React's unreadable #441). */
export async function getJournal(taskId: string): Promise<JournalView | { error: string }> {
  try {
    return await daemon<JournalView>(`/api/tasks/${encodeURIComponent(taskId)}/journal`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/journal: not found$/.test(message)) {
      const machine = await currentMachine();
      return { error: `jin on ${machine === "local" ? "this machine" : machine} is older and has no journal yet. Update jin there (Machines → Update jin).` };
    }
    return { error: message };
  }
}

/** You, starting a new path in a task's journal from row `from`: its files put back as they were there (restore) or kept. Null, or why not. */
export async function branchJournal(taskId: string, from: number, why: string, restore: boolean): Promise<{ error: string } | null> {
  try {
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/journal/branch`, { method: "POST", json: { from, why, restore } });
    return null;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Claude Code's user settings on a machine ("local": this one). */
export async function getClaudeSettings(machine: string): Promise<ClaudeSettingsFile | { error: string }> {
  try {
    return await daemon<ClaudeSettingsFile>("/api/claude-settings", { machine });
  } catch (err) {
    return fail(err);
  }
}

/** Write them, if the file is still the version `base` names. */
export async function saveClaudeSettings(machine: string, settings: Record<string, unknown>, base: string): Promise<ClaudeSettingsFile | { error: string }> {
  try {
    return await daemon<ClaudeSettingsFile>("/api/claude-settings", { machine, method: "PUT", json: { settings, base } });
  } catch (err) {
    return fail(err);
  }
}

export async function getAgentSettings(machine: string, agent: HarnessSettingsFile["agent"]): Promise<HarnessSettingsFile | { error: string }> {
  try {
    return await daemon<HarnessSettingsFile>(`/api/agents/${agent}/settings`, { machine });
  } catch (err) {
    return fail(err);
  }
}

/** Save a coding agent's settings: the forms' object, or the file's text edited by hand. */
export async function saveAgentSettings(machine: string, agent: HarnessSettingsFile["agent"], change: { settings: Record<string, unknown> } | { text: string }, base: string): Promise<HarnessSettingsFile | { error: string }> {
  try {
    return await daemon<HarnessSettingsFile>(`/api/agents/${agent}/settings`, { machine, method: "PUT", json: { ...change, base } });
  } catch (err) {
    return fail(err);
  }
}

/** The skills a chat of this kind can run (for the composer's / picker). */
export async function chatSkills(kind: string): Promise<ChatSkill[]> {
  return daemon<ChatSkill[]>(`/api/chat-skills?kind=${encodeURIComponent(kind)}`, { timeoutMs: 30_000 }).catch(() => []);
}

// ---------------------------------------------------------------- jin docs (on the home)

const docPath = (id: string) => `/api/docs/${encodeURIComponent(id)}`;

export async function listDocs(q?: string, tag?: string): Promise<DocSummary[]> {
  return failSafe(async () => {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (tag) qs.set("tag", tag);
    return daemon<DocSummary[]>(`/api/docs${qs.size ? `?${qs}` : ""}`);
  });
}

export async function createDoc(title?: string, body?: string): Promise<Doc | { error: string }> {
  try {
    const d = await daemon<Doc>("/api/docs", { method: "POST", json: { title: title ?? "", body: body ?? "" } });
    revalidatePath("/", "layout");
    return d;
  } catch (err) {
    return fail(err);
  }
}

export async function getDoc(id: string): Promise<DocFull | { error: string }> {
  try {
    return await daemon<DocFull>(docPath(id), { timeoutMs: 8_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Save a doc's text, title or tags; `base` is the version the change was made on (409 when it moved). */
export async function saveDoc(id: string, patch: { title?: string; body?: string; tags?: string[] }, base: number): Promise<Doc | { error: string; conflict?: boolean }> {
  try {
    return await daemon<Doc>(docPath(id), { method: "PUT", json: { ...patch, base } });
  } catch (err) {
    const f = fail(err);
    return { ...f, conflict: /changed since you opened it/.test(f.error) };
  }
}

export async function archiveDoc(id: string, archived = true): Promise<void> {
  return failSafe(async () => {
    await daemon(docPath(id), { method: "PATCH", json: { archived } });
    revalidatePath("/", "layout");
  });
}

export async function commentDoc(id: string, text: string, anchor: DocAnchor | null): Promise<DocThread | { error: string }> {
  try {
    return await daemon<DocThread>(`${docPath(id)}/threads`, { method: "POST", json: { text, anchor } });
  } catch (err) {
    return fail(err);
  }
}

export async function replyDoc(id: string, threadId: string, text: string): Promise<DocThread | { error: string }> {
  try {
    return await daemon<DocThread>(`${docPath(id)}/threads/${encodeURIComponent(threadId)}/comments`, { method: "POST", json: { text } });
  } catch (err) {
    return fail(err);
  }
}

export async function resolveDocThread(id: string, threadId: string, resolved: boolean): Promise<DocThread | { error: string }> {
  try {
    return await daemon<DocThread>(`${docPath(id)}/threads/${encodeURIComponent(threadId)}`, { method: "PATCH", json: { resolved } });
  } catch (err) {
    return fail(err);
  }
}

export async function decideDocSuggestion(id: string, suggestionId: string, accept: boolean, base: number): Promise<{ doc: Doc; suggestion: DocSuggestion } | { error: string }> {
  try {
    return await daemon<{ doc: Doc; suggestion: DocSuggestion }>(`${docPath(id)}/suggestions/${encodeURIComponent(suggestionId)}/${accept ? "accept" : "reject"}`, { method: "POST", json: { base } });
  } catch (err) {
    return fail(err);
  }
}

/** Ask jin in the doc's chat (it starts on first use). */
export async function askDoc(id: string, prompt: string, choice: RunChoice = {}): Promise<{ id: string }> {
  return failSafe(async () => {
    const r = await daemon<{ chatId: string }>(`${docPath(id)}/ask`, { method: "POST", json: { prompt, ...choice } });
    return { id: r.chatId };
  });
}

/** A finished turn's work, folded away in the chat view (`turn.work`): its events, when you open it. */
export async function chatWork(sessionId: string, from: number, to: number): Promise<SessionEvent[] | null> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) return null;
  return daemon<SessionEvent[]>(`/api/sessions/${encodeURIComponent(sessionId)}/events?after=${from - 1}&before=${to + 1}&for=chat`).catch(() => null);
}

/** A doc chat's session and its events (when jin's chat for a doc started from a comment). */
export async function docChat(chatId: string): Promise<{ session: Session; events: SessionEvent[] } | null> {
  try {
    const [session, events] = await Promise.all([daemon<Session>(`/api/sessions/${encodeURIComponent(chatId)}`), daemon<SessionEvent[]>(`/api/sessions/${encodeURIComponent(chatId)}/events?for=chat`)]);
    return { session, events };
  } catch {
    return null;
  }
}

export async function docVersions(id: string): Promise<DocVersion[]> {
  return failSafe(async () => {
    return daemon<DocVersion[]>(`${docPath(id)}/versions`);
  });
}

export async function docVersion(id: string, version: number): Promise<{ version: number; title: string; body: string; by: string; at: string }> {
  return failSafe(async () => {
    return daemon(`${docPath(id)}/versions/${version}`);
  });
}

export async function restoreDocVersion(id: string, version: number, base: number): Promise<Doc | { error: string }> {
  try {
    return await daemon<Doc>(`${docPath(id)}/versions/${version}/restore`, { method: "POST", json: { base } });
  } catch (err) {
    return fail(err);
  }
}

/** A doc for a task (from its "+" menu): tagged with the task, linked to it, so its Claude Code can read it. */
export async function createTaskDoc(taskId: string): Promise<Doc | { error: string }> {
  try {
    const d = await daemon<Doc>("/api/docs", { method: "POST", json: { title: "", body: "", tags: [taskId.toLowerCase()] } });
    // The link lives with the task, on the task's machine (the doc lives on jin's home).
    await daemon(`/api/tasks/${encodeURIComponent(taskId)}/links`, { method: "POST", json: { url: `doc:${d.id}` } }).catch(() => {});
    revalidatePath("/", "layout");
    return d;
  } catch (err) {
    return fail(err);
  }
}

/** What a doc tab in a task needs: the doc, its chat with jin, and where the chat streams from. */
export async function docTab(id: string): Promise<{ doc: DocFull; chat: { session: Session; events: SessionEvent[] } | null; wsBase: string } | { error: string }> {
  try {
    const doc = await daemon<DocFull>(docPath(id));
    const chat = doc.chatId ? await docChat(doc.chatId) : null;
    return { doc, chat, wsBase: await daemonWsBase({ home: true }) };
  } catch (err) {
    return fail(err);
  }
}

/** Name a task's doc link after the doc's title (linking again looks the title up). */
export async function relabelTaskDoc(taskId: string, docId: string): Promise<void> {
  await daemon(`/api/tasks/${encodeURIComponent(taskId)}/links`, { method: "POST", json: { url: `doc:${docId}` } }).catch(() => {});
}

export async function renameDoc(id: string, title: string): Promise<Doc | { error: string }> {
  try {
    const d = await daemon<Doc>(docPath(id), { method: "PATCH", json: { title } });
    revalidatePath("/", "layout");
    return d;
  } catch (err) {
    return fail(err);
  }
}

/** Your Notion connections (through Composio), to sync a doc through. */
export async function notionConnections(): Promise<NotionConnection[] | { error: string }> {
  try {
    return await daemon<NotionConnection[]>("/api/composio/notion/connections", { timeoutMs: 30_000 });
  } catch (err) {
    return fail(err);
  }
}

/** Notion pages a doc can go under, found by title. */
export async function notionPages(account: string, q: string): Promise<NotionTarget[] | { error: string }> {
  try {
    return await daemon<NotionTarget[]>(`/api/composio/notion/pages?account=${encodeURIComponent(account)}&q=${encodeURIComponent(q)}`, { timeoutMs: 30_000 });
  } catch (err) {
    return fail(err);
  }
}

export async function docNotionLink(id: string): Promise<NotionLink | null | { error: string }> {
  try {
    return await daemon<NotionLink | null>(`${docPath(id)}/notion`);
  } catch (err) {
    return fail(err);
  }
}

/** Sync a doc to Notion: its page when it has one, else a new page under `parentId` through `account`. */
export async function syncDocToNotion(id: string, o: { account?: string; parentId?: string } = {}): Promise<NotionLink | { error: string }> {
  try {
    return await daemon<NotionLink>(`${docPath(id)}/notion`, { method: "POST", json: o, timeoutMs: 120_000 });
  } catch (err) {
    return fail(err);
  }
}

export async function unlinkDocFromNotion(id: string): Promise<{ error: string } | null> {
  try {
    await daemon(`${docPath(id)}/notion`, { method: "DELETE" });
    return null;
  } catch (err) {
    return fail(err);
  }
}

export async function duplicateDoc(id: string): Promise<Doc | { error: string }> {
  try {
    const d = await daemon<Doc>(`${docPath(id)}/duplicate`, { method: "POST" });
    revalidatePath("/", "layout");
    return d;
  } catch (err) {
    return fail(err);
  }
}

/** Delete a doc for good (its versions, comments and suggestions too). */
export async function deleteDoc(id: string): Promise<{ deleted: true } | { error: string }> {
  try {
    await daemon(docPath(id), { method: "DELETE" });
    revalidatePath("/", "layout");
    return { deleted: true };
  } catch (err) {
    return fail(err);
  }
}

/** Every open task on every machine that answers, for "move to task". */
export async function taskTargets(): Promise<{ id: string; title: string; machine: string; machineLabel: string }[]> {
  const machines = await daemon<Machine[]>("/api/machines", { local: true }).catch(() => [] as Machine[]);
  const places = [{ id: "local", label: await thisMachineName() }, ...machines.filter((m) => m.connected).map((m) => ({ id: m.id, label: m.label }))];
  const lists = await Promise.all(
    places.map((m) =>
      daemon<{ id: string; title: string | null; slug: string; state: string; archived?: boolean }[]>("/api/tasks", { machine: m.id, timeoutMs: 4000 })
        .then((ts) => ts.filter((t) => t.state === "ready" && !t.archived).map((t) => ({ id: t.id, title: t.title ?? t.slug, machine: m.id, machineLabel: m.label })))
        .catch(() => []),
    ),
  );
  return lists.flat();
}

// ---------------------------------------------------------------- a task's agent room

const roomPath = (taskId: string, rest = "") => `/api/tasks/${encodeURIComponent(taskId)}/room${rest}`;

/** The room: its agents, tabs and threads, one thread's messages after `after`, what waits on you. */
export async function getRoom(taskId: string, after = 0, thread = 1): Promise<RoomState | { error: string }> {
  try {
    return await daemon<RoomState>(roomPath(taskId, `?after=${after}&thread=${thread}`));
  } catch (err) {
    return fail(err);
  }
}

/** Say something in a thread: the agents you @-mention take a turn there (tabs are only marked). */
/** route: false says it without routing it, even when it names nobody and the room routes. */
export async function postRoomMessage(taskId: string, text: string, thread = 1, route = true): Promise<RoomMessage | { error: string }> {
  try {
    return await daemon<RoomMessage>(roomPath(taskId, "/messages"), { method: "POST", json: { text, thread, route } });
  } catch (err) {
    return fail(err);
  }
}

/** Take a message out of the room (yours or anyone's). */
export async function deleteRoomMessage(taskId: string, seq: number): Promise<{ removed: true } | { error: string }> {
  try {
    return await daemon<{ removed: true }>(roomPath(taskId, `/messages/${seq}`), { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

/** Open a thread: its title, what it is about, and what may and may not be discussed in it. */
export async function openRoomThread(taskId: string, t: { title: string; description: string; rules: string }): Promise<RoomThread | { error: string }> {
  try {
    return await daemon<RoomThread>(roomPath(taskId, "/threads"), { method: "POST", json: t });
  } catch (err) {
    return fail(err);
  }
}

export async function editRoomThread(taskId: string, no: number, t: { title?: string; description?: string; rules?: string }): Promise<RoomThread | { error: string }> {
  try {
    return await daemon<RoomThread>(roomPath(taskId, `/threads/${no}`), { method: "PATCH", json: t });
  } catch (err) {
    return fail(err);
  }
}

/** Close a thread (no new posts), with what it concluded when there is something; or open it again. */
export async function closeRoomThread(taskId: string, no: number, conclusion: string | null): Promise<RoomThread | { error: string }> {
  try {
    return await daemon<RoomThread>(roomPath(taskId, `/threads/${no}/close`), { method: "POST", json: { conclusion } });
  } catch (err) {
    return fail(err);
  }
}

export async function reopenRoomThread(taskId: string, no: number): Promise<RoomThread | { error: string }> {
  try {
    return await daemon<RoomThread>(roomPath(taskId, `/threads/${no}/reopen`), { method: "POST" });
  } catch (err) {
    return fail(err);
  }
}

/** You read a thread up to a message. */
export async function readRoomThread(taskId: string, no: number, upto: number): Promise<void> {
  await daemon(roomPath(taskId, `/threads/${no}/read`), { method: "POST", json: { upto } }).catch(() => {});
}

/** Add an agent tab to the room (it reads and posts through jin's tools when you ask it), or take it out. */
export async function addRoomTab(taskId: string, terminalId: string, handle?: string): Promise<RoomMember | { error: string }> {
  try {
    return await daemon<RoomMember>(roomPath(taskId, "/members"), { method: "POST", json: { terminalId, handle } });
  } catch (err) {
    return fail(err);
  }
}

export async function removeRoomTab(taskId: string, terminalId: string): Promise<{ removed: true } | { error: string }> {
  try {
    return await daemon<{ removed: true }>(roomPath(taskId, `/members/${encodeURIComponent(terminalId)}`), { method: "DELETE" });
  } catch (err) {
    return fail(err);
  }
}

export async function pinRoomMessage(taskId: string, seq: number, pinned: boolean): Promise<RoomMessage | { error: string }> {
  try {
    return await daemon<RoomMessage>(roomPath(taskId, `/messages/${seq}`), { method: "PATCH", json: { pinned } });
  } catch (err) {
    return fail(err);
  }
}

/** Add an agent to the room (no id), or change one's profile. */
export async function saveRoomAgent(taskId: string, id: string | null, profile: RoomProfile): Promise<RoomAgent | { error: string }> {
  try {
    return await daemon<RoomAgent>(roomPath(taskId, id ? `/agents/${encodeURIComponent(id)}` : "/agents"), { method: id ? "PATCH" : "POST", json: profile });
  } catch (err) {
    return fail(err);
  }
}

/** Remove an agent, stop its turn, or start it over with a new session ("fresh"). */
export async function roomAgentAction(taskId: string, id: string, action: "remove" | "stop" | "fresh" | "continue"): Promise<{ ok: true } | { error: string }> {
  try {
    const path = roomPath(taskId, `/agents/${encodeURIComponent(id)}`);
    await daemon(action === "remove" ? path : `${path}/${action}`, { method: action === "remove" ? "DELETE" : "POST" });
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Steer a working room agent: a note into its running turn (said in its thread too), or, when its
 * turn cannot take one, its next turn. redirect: stop the turn, and the note starts the next one.
 */
export async function steerRoomAgent(taskId: string, id: string, text: string, redirect = false): Promise<{ how: "steered" | "queued" | "redirected" } | { error: string }> {
  try {
    const r = await daemon<{ how: "steered" | "queued" | "redirected" }>(roomPath(taskId, `/agents/${encodeURIComponent(id)}/steer`), { method: "POST", json: { text, redirect } });
    return { how: r.how };
  } catch (err) {
    return fail(err);
  }
}

/** An agent's own steps (its session's events): for you to look at, never shown to the other agents. */
/** A room agent's session events; asChat: as a chat shows them (finished turns folded away). */
export async function roomAgentEvents(taskId: string, id: string, after = 0, asChat = false): Promise<SessionEvent[]> {
  return daemon<SessionEvent[]>(roomPath(taskId, `/agents/${encodeURIComponent(id)}/events?after=${after}${asChat ? "&for=chat" : ""}`)).catch(() => []);
}

/** Answer a room agent's questions (by question text); it goes on with them. */
export async function answerRoomQuestion(taskId: string, questionId: string, answers: Record<string, string>): Promise<{ ok: true } | { error: string }> {
  try {
    await daemon(roomPath(taskId, `/questions/${encodeURIComponent(questionId)}`), { method: "POST", json: { answers } });
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function decideRoomApproval(taskId: string, approvalId: string, decision: "approve" | "reject"): Promise<{ ok: true } | { error: string }> {
  try {
    await daemon(roomPath(taskId, `/approvals/${encodeURIComponent(approvalId)}`), { method: "POST", json: { decision } });
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Let the agents an agent's message names take their turn on it, or not. */
export async function decideRoomRequest(taskId: string, seq: number, decision: "approve" | "reject"): Promise<RoomMessage | { error: string }> {
  try {
    return await daemon<RoomMessage>(roomPath(taskId, `/requests/${seq}`), { method: "POST", json: { decision } });
  } catch (err) {
    return fail(err);
  }
}

/** For the task's Room tab: agents working, agents waiting on you, the last message. */
export async function roomStatus(taskId: string): Promise<RoomTabStatus | null> {
  return daemon<RoomTabStatus>(roomPath(taskId, "/status")).catch(() => null);
}
export type RoomTabStatus = { working: number; waiting: number; lastSeq: number; name: string | null };

/** Name the room (its tab's title); an empty name goes back to "Room". */
export async function renameRoom(taskId: string, name: string): Promise<RoomTabStatus | { error: string }> {
  try {
    return await daemon<RoomTabStatus>(roomPath(taskId, ""), { method: "PATCH", json: { name } });
  } catch (err) {
    return fail(err);
  }
}

/**
 * How the room routes a message that names nobody: on or off, the model that picks (null: the small
 * default) and your rules; what is not given stays.
 */
export async function setRoomRouting(taskId: string, routing: RoomRouting & { routing: boolean }): Promise<RoomRouting | { error: string }> {
  try {
    return await daemon<RoomRouting>(roomPath(taskId, ""), { method: "PATCH", json: routing });
  } catch (err) {
    return fail(err);
  }
}

/** Start the room over: its messages go, every agent begins a new session (the agents stay). */
export async function clearRoom(taskId: string): Promise<{ ok: true } | { error: string }> {
  try {
    await daemon(roomPath(taskId, "/messages"), { method: "DELETE" });
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Background failures on a machine (this one unless named). */
export async function listProblems(machine?: string): Promise<Problem[]> {
  return daemon<Problem[]>("/api/problems", { machine, timeoutMs: 4000 }).catch(() => []);
}

export async function clearProblems(machine: string): Promise<{ ok: true } | { error: string }> {
  try {
    await daemon("/api/problems", { method: "DELETE", machine });
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
