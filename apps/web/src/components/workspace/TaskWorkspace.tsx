"use client";
import { Empty, Failed, Loading } from "@/components/States";
import Editor, { type OnMount } from "@monaco-editor/react";
import { Activity, Archive, ArchiveRestore, ArrowRightLeft, ClipboardCopy, Columns2, Rows2, File, FileText, FolderTree, GitCompare, GitPullRequest, MoreHorizontal, Network, PanelRightClose, Users, UserPlus, Square, Trash2, GitFork, PanelRightOpen, Pencil, Play, Plus, RotateCcw, SquareTerminal, X, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { archivedTerminals, listAgents, clearRoom, renameRoom, closeTerminal, createTaskDoc, docTab, getRoom, listDocs, roomAgentAction, roomStatus, relabelTaskDoc, renameDoc, openTerminal, readFile, restartTerminal, startTerminal, updateTerminal, writeFile } from "@/lib/actions";
import { DocPage } from "../docs/DocPage";
import { docMenu } from "../docs/docMenu";
import type { DocFull, Session, SessionEvent } from "@/lib/daemon";
import { useArmedConfirm } from "@/lib/confirm";
import { AGENT_LABEL, fromTerminal } from "@/lib/agent-state";
import { harnessLabel } from "@/lib/harnesses";
import { act } from "@/lib/notices";
import type { AgentId, MachineAgents, TaskPR, TerminalInfo } from "@/lib/daemon";
import { setVisibleTerminals } from "@/lib/presence";
import { activate, focusPane, leave as leavePane, move, nextPane, panesOf, parseLayout, reconcile, resize, shownIn, single, split as splitPane, tabsIn, type PaneLayout } from "@/lib/pane-layout";
import { useTabShortcuts } from "@/lib/shortcuts";
import { registerTabs, touchTab, unregisterTabs } from "@/lib/tabs";
import { readLayout, updateLayout } from "@/lib/layout";
import { isPhone, usePhone } from "@/lib/phone";
import { useResolvedTheme } from "@/lib/theme";
import { contextMenu, openContextMenu, type MenuItem } from "../ContextMenu";
import { RenameInput } from "../RenameInput";
import { StatusMark, ThermalMark } from "../ThermalMark";
import { Panes, type PhonePane } from "../Panes";
import { type SideTab, TaskSidePanel } from "./TaskSidePanel";
import { TaskLabel, TaskPRBadges } from "./TaskPRs";
import { DiffView } from "./DiffView";
import { base, defineTheme, language } from "./monaco";
import { TerminalView } from "./TerminalView";
import { PaneArea, TAB_MIME, type Zone } from "./PaneArea";
import { TaskGraph } from "@/components/graph/TaskGraph";
import { RoomPanel } from "./RoomPanel";
import { Boundary } from "../Boundary";

const running = (t: TerminalInfo) => t.status !== "exited" && t.status !== "interrupted";

// Opening is not idempotent and React runs effects twice in development: one request per key.
const pending = new Map<string, Promise<TerminalInfo>>();
function once(key: string, fn: () => Promise<TerminalInfo>): Promise<TerminalInfo> {
  let p = pending.get(key);
  if (!p) {
    p = fn().finally(() => setTimeout(() => pending.delete(key), 1500));
    pending.set(key, p);
  }
  return p;
}

interface Doc {
  content: string;
  saved: string;
  error?: string;
}

/** Tab keys: "t:<terminal id>", "f:<file path>", "d:<doc id>", "room", "graph" or "changes". */
type Key = string;
const termKey = (id: string) => `t:${id}`;
const fileKey = (p: string) => `f:${p}`;
const docKey = (id: string) => `d:${id}`;
type DocTab = { doc: DocFull; chat: { session: Session; events: SessionEvent[] } | null; wsBase: string } | { error: string };

/**
 * A task's tabs: agent sessions (Claude Code, Codex), terminals, the room, docs, open files, the
 * graph and the diff. Terminals persist (daemon-side) across reloads and restarts; an interrupted
 * one starts again when shown, and its agent resumes its conversation.
 *
 * The tabs can be split into panes, side by side or stacked, each with its own tab bar and shown
 * tab (lib/pane-layout.ts; drawn by PaneArea). The tabs are always in their pane's bar, one pane
 * or several; the top bar holds the task's title, its pull requests and the panel buttons. New
 * tabs open in the focused pane, and ⌘W, ⌘1–9 and ⌘\ act on it. A tab is in one pane at a time:
 * a terminal has one size. (A phone keeps the tabs in the top bar, for now.)
 */
export function TaskWorkspace({
  machine,
  taskId,
  subtitle,
  terminals,
  prs,
  wsBase,
}: {
  /** The machine the task is on: what is remembered for it (open files, the active tab) is per machine. */
  machine: string;
  taskId: string;
  subtitle: string;
  terminals: TerminalInfo[];
  prs: TaskPR[];
  wsBase: string;
}) {
  const router = useRouter();
  const root = useRef<HTMLElement>(null);
  const editorTheme = useResolvedTheme(root);
  const [error, setError] = useState<string | null>(null);

  // ---------------------------------------------------------------- terminals
  const [local, setLocal] = useState<Record<string, TerminalInfo>>({});
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const started = useRef(new Set<string>());
  const remember = (t: TerminalInfo) => setLocal((l) => ({ ...l, [t.id]: t }));
  const unhide = (id: string) =>
    setClosed((c) => {
      const next = new Set(c);
      next.delete(id);
      return next;
    });

  // Server list (refreshed by the shell), overlaid with what this view just created or started.
  const terms = useMemo(() => {
    const byId = new Map(terminals.map((t) => [t.id, t]));
    for (const t of Object.values(local)) {
      const server = byId.get(t.id);
      if (!server || (!running(server) && running(t))) byId.set(t.id, t);
    }
    // Agent sessions first, then shells; each oldest first.
    return [...byId.values()].filter((t) => !closed.has(t.id)).sort((a, b) => (a.kind === b.kind ? a.createdAt.localeCompare(b.createdAt) : a.kind === "agent" ? -1 : 1));
  }, [terminals, local, closed]);

  // ---------------------------------------------------------------- files
  const scope = machine === "local" ? taskId : `${machine}:${taskId}`;
  const filesKey = `jin-files:${scope}`;
  const [files, setFiles] = useState<string[]>([]);
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  const [changesOpen, setChangesOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  // jin docs open as tabs (the task's own docs, made from "+"): their ids, what each needs, their titles.
  const [docTabs, setDocTabs] = useState<string[]>([]);
  const [docData, setDocData] = useState<Record<string, DocTab>>({});
  const [docTitles, setDocTitles] = useState<Record<string, string>>({});
  // The task's agent room is always a tab (one room per task).
  const roomOpen = true;
  // The right panel shows files or activity (remembered across tasks).
  const [side, setSideState] = useState<SideTab>("files");
  useEffect(() => {
    try {
      const t = localStorage.getItem("jin-task-side");
      if (t === "files" || t === "activity") setSideState(t);
    } catch {}
  }, []);
  const setSide = (t: SideTab) => {
    setSideState(t);
    try {
      localStorage.setItem("jin-task-side", t);
    } catch {}
    // Choosing one shows the panel if it was hidden.
    if (readLayout().asideHidden?.task) updateLayout((l) => ({ ...l, asideHidden: { ...l.asideHidden, task: false } }));
  };
  const docsRef = useRef(docs);
  docsRef.current = docs;
  // On a phone the tabs' body and the side panel are one at a time (the switcher under the bar).
  const [phonePane, setPhonePane] = useState<PhonePane>("left");
  const toBody = () => setPhonePane("left");

  // ---------------------------------------------------------------- panes, and the tab each shows
  // Remembered per task (and machine), as the open files are. Before panes, one tab was.
  const panesKey = `jin-panes:${scope}`;
  const oldActiveKey = `jin-task-tab:${scope}`;
  const [layout, setLayout] = useState<PaneLayout>(single);
  // Nothing is saved until what was saved is read back, so a first render cannot overwrite it.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(filesKey) ?? "null") as { tabs?: string[]; docs?: string[]; room?: boolean } | null;
      if (saved?.tabs?.length) setFiles(saved.tabs);
      if (saved?.docs?.length) setDocTabs(saved.docs);
      const stored = localStorage.getItem(panesKey);
      let l = parseLayout(stored ? JSON.parse(stored) : null);
      // ?terminal=<id> (a notification's link) shows that agent tab, in its pane.
      const wanted = new URLSearchParams(window.location.search).get("terminal");
      const want = wanted ? termKey(wanted) : stored ? null : localStorage.getItem(oldActiveKey);
      if (want) l = activate(l, want);
      setLayout(l);
    } catch {}
    setRestored(true);
  }, [filesKey, panesKey, oldActiveKey]);

  const tabs: Key[] = [...terms.map((t) => termKey(t.id)), ...(roomOpen ? ["room"] : []), ...docTabs.map(docKey), ...files.map(fileKey), ...(graphOpen ? ["graph"] : []), ...(changesOpen ? ["changes"] : [])];
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // The layout fitted to the open tabs: closed ones dropped, new ones in the focused pane.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const view = useMemo(() => reconcile(layout, tabs), [layout, tabs.join("\n")]);
  /** Change the layout, from its state fitted to the tabs open now. */
  const update = useCallback((f: (l: PaneLayout, order: Key[]) => PaneLayout) => setLayout((l) => f(reconcile(l, tabsRef.current), tabsRef.current)), []);
  /** Show a tab (in its pane, or a new one in the focused pane) and focus its pane. */
  const setActive = useCallback((k: Key) => update((l) => activate(l, k)), [update]);
  useEffect(() => {
    try {
      localStorage.setItem(filesKey, JSON.stringify({ tabs: files, docs: docTabs }));
      if (restored) localStorage.setItem(panesKey, JSON.stringify(view));
    } catch {}
  }, [filesKey, panesKey, files, docTabs, view, restored]);

  // A phone shows one pane: every tab in one bar (its own layout for panes is to come).
  const phone = usePhone();
  const paneIds = phone ? [view.focus] : panesOf(view.root);
  const paneTabs = (pane: string) => (phone ? tabs : tabsIn(view, pane, tabs));
  const shown: Record<string, Key | null> = Object.fromEntries(paneIds.map((p) => [p, shownIn(view, p, tabs)]));
  const termOf = (k: Key | null | undefined) => (k?.startsWith("t:") ? (terms.find((t) => termKey(t.id) === k) ?? null) : null);
  // What the focused pane shows: what the keyboard, the side panel and the phone switcher follow.
  const current: Key | null = shown[view.focus] ?? null;
  const currentTerm = termOf(current);
  const currentFile = current?.startsWith("f:") ? current.slice(2) : null;
  // Every pane's shown tab: each is loaded, started and watched (notifications) as it shows.
  const visible = paneIds.map((p) => shown[p]).filter((k): k is Key => !!k);
  const visibleTerms = visible.map(termOf).filter((t): t is TerminalInfo => !!t);
  const visibleFiles = visible.filter((k) => k.startsWith("f:")).map((k) => k.slice(2));
  const visibleDocs = visible.filter((k) => k.startsWith("d:")).map((k) => k.slice(2));
  const [dragging, setDragging] = useState<Key | null>(null);

  // Every doc tab's title, even before it is shown.
  useEffect(() => {
    if (!docTabs.some((id) => !(id in docTitles))) return;
    void listDocs()
      .then((all) => setDocTitles((t) => ({ ...Object.fromEntries(all.filter((d) => docTabs.includes(d.id)).map((d) => [d.id, d.title])), ...t })))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docTabs.join(",")]);
  // A doc tab loads when first shown, in whichever pane.
  const docsLoading = useRef(new Set<string>());
  useEffect(() => {
    for (const id of visibleDocs) {
      if (docData[id] || docsLoading.current.has(id)) continue;
      docsLoading.current.add(id);
      void docTab(id).then((r) => {
        docsLoading.current.delete(id);
        setDocData((d) => ({ ...d, [id]: r }));
        if (!("error" in r)) setDocTitles((t) => ({ ...t, [id]: r.doc.title }));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleDocs.join(","), docData]);
  const openRoom = () => setActive("room");
  // The Room tab says what goes on in it: agents working or waiting on you, and messages you have not seen.
  const [room, setRoom] = useState<{ working: number; waiting: number; lastSeq: number; name: string | null }>({ working: 0, waiting: 0, lastSeq: 0, name: null });
  const [roomRenaming, setRoomRenaming] = useState(false);
  const roomName = room.name || "Room";
  const saveRoomName = async (v: string) => {
    setRoomRenaming(false);
    // Naming it "Room" again drops the name (an empty field just cancels, as everywhere).
    const r = await renameRoom(taskId, v.trim().toLowerCase() === "room" ? "" : v);
    if ("error" in r) setError(r.error);
    else setRoom(r);
  };
  const [roomSeen, setRoomSeen] = useState(0);
  const [roomIntent, setRoomIntent] = useState<{ n: number; action: "add-agent" } | null>(null);
  const [roomEpoch, setRoomEpoch] = useState(0);
  const seenKey = `jin-room-seen:${scope}`;
  useEffect(() => {
    try {
      setRoomSeen(Number(localStorage.getItem(seenKey) ?? 0));
    } catch {}
    let live = true;
    const load = () => document.visibilityState === "visible" && void roomStatus(taskId).then((r) => live && r && setRoom(r));
    load();
    const t = setInterval(load, 4000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [taskId, seenKey]);
  const seeRoom = (seq: number) => {
    setRoomSeen((s) => Math.max(s, seq));
    try {
      localStorage.setItem(seenKey, String(seq));
    } catch {}
  };
  const roomMenu = (): MenuItem[] => [
    { label: "Rename", icon: Pencil, run: () => (openRoom(), setRoomRenaming(true)) },
    { divider: true },
    { label: "Add an agent", icon: UserPlus, run: () => (openRoom(), setRoomIntent((i) => ({ n: (i?.n ?? 0) + 1, action: "add-agent" }))) },
    {
      label: "Copy the conversation",
      icon: ClipboardCopy,
      hint: "markdown",
      run: async () => {
        const r = await getRoom(taskId, 0);
        if ("error" in r) return setError(r.error);
        const text = r.messages.map((m) => (m.kind === "note" ? `_${m.text}_` : `**${m.author === "you" ? "You" : `${m.authorName} (@${m.authorHandle})`}** · ${new Date(m.at).toLocaleString()}\n\n${m.text}`)).join("\n\n---\n\n");
        void navigator.clipboard?.writeText(`# ${taskId} · agent room\n\n${text}\n`);
      },
    },
    { divider: true },
    {
      label: "Stop every agent",
      icon: Square,
      disabled: room.working + room.waiting === 0,
      run: async () => {
        const r = await getRoom(taskId, Number.MAX_SAFE_INTEGER);
        if ("error" in r) return setError(r.error);
        await Promise.all(r.agents.filter((a) => a.state === "running" || a.state === "waiting_approval").map((a) => roomAgentAction(taskId, a.id, "stop")));
      },
    },
    {
      label: "Clear the room",
      icon: Trash2,
      danger: true,
      confirm: "Clear the room? Its messages go, and every agent starts a new session. The agents stay.",
      run: async () => {
        const r = await clearRoom(taskId);
        if ("error" in r) return setError(r.error);
        seeRoom(0);
        setRoom((x) => ({ ...x, lastSeq: 0 }));
        setRoomEpoch((n) => n + 1);
      },
    },
    ...paneItems("room"),
  ];
  /** Open a jin doc as a tab of this task (a doc an agent wrote in the room). */
  const openDocTab = (id: string) => {
    setDocTabs((t) => (t.includes(id) ? t : [...t, id]));
    setActive(docKey(id));
  };
  /** A new doc for this task: linked to it (its Claude Code can read it) and opened as a tab. */
  const newDoc = async () => {
    const d = await createTaskDoc(taskId);
    if ("error" in d) return setError(d.error);
    setDocTabs((t) => [...t, d.id]);
    setActive(docKey(d.id));
    router.refresh();
  };
  // The task's link to a doc takes the doc's title once you stop typing it (after the doc saved it).
  const relabel = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const relabelSoon = (id: string) => {
    clearTimeout(relabel.current);
    relabel.current = setTimeout(() => void relabelTaskDoc(taskId, id), 3000);
  };
  const [docRenaming, setDocRenaming] = useState<string | null>(null);
  const renameDocTab = async (id: string, v: string) => {
    setDocRenaming(null);
    const t = v.trim() || "Untitled";
    setDocTitles((x) => ({ ...x, [id]: t }));
    const r = await renameDoc(id, t);
    if ("error" in r) return setError(r.error);
    void relabelTaskDoc(taskId, id);
  };
  const docTabMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    openContextMenu(
      e,
      docMenu({
        doc: { id, title: docTitles[id] || "Untitled" },
        at: { clientX: e.clientX, clientY: e.clientY },
        rename: () => setDocRenaming(id),
        opened: (copy) => {
          setDocTabs((t) => [...t, copy]);
          setActive(docKey(copy));
        },
        gone: () => {
          closeDoc(id);
          router.refresh();
        },
        task: { id: taskId, machine, openInDocs: () => router.push(`/docs/${id}`) },
        onError: setError,
      }).concat(paneItems(docKey(id))),
    );
  };
  const closeDoc = (id: string) => {
    leave(docKey(id));
    setDocTabs((t) => t.filter((x) => x !== id));
    setDocData((d) => {
      const { [id]: _, ...rest } = d;
      return rest;
    });
  };

  useEffect(() => {
    if (current) touchTab(current);
  }, [current]);

  // ---------------------------------------------------------------- terminal actions
  // The machine's agents: what new sessions start (its default), and each tab's name for its own.
  const [agents, setAgents] = useState<MachineAgents | null>(null);
  useEffect(() => {
    let live = true;
    // A machine that does not say (an older jin) labels sessions as plain "agent".
    void listAgents().then((a) => live && !("error" in a) && setAgents(a));
    return () => {
      live = false;
    };
  }, [machine]);
  const agentLabel = agents?.agents.find((a) => a.id === agents.default)?.label ?? "agent";
  const labelOf = (t: TerminalInfo) => agents?.agents.find((a) => a.id === t.agent)?.label ?? harnessLabel(t.agent);
  const create = useCallback(
    (kind: "agent" | "shell", agent?: AgentId) =>
      once(`${scope}:${kind}:${agent ?? ""}:new:${terms.filter((t) => t.kind === kind).length}`, () => openTerminal({ taskId, kind, ...(agent ? { agent } : {}) }))
        .then((t) => {
          remember(t);
          setActive(termKey(t.id));
          router.refresh();
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
    [taskId, terms, router],
  );
  /** A new tab that carries on from this one's conversation (Claude Code --fork-session). */
  const fork = (t: TerminalInfo) =>
    openTerminal({ taskId, kind: "agent", forkFrom: t.id })
      .then((n) => {
        remember(n);
        setActive(termKey(n.id));
        router.refresh();
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  const start = (id: string) =>
    once(`start:${machine}:${id}`, () => startTerminal(id))
      .then(remember)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));

  // A task always has something open: its first agent session.
  useEffect(() => {
    if (terminals.length === 0 && terms.length === 0 && files.length === 0 && docTabs.length === 0) void create("agent");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terms.length, files.length, docTabs.length]);

  // An interrupted tab (daemon restart) starts again when shown, in any pane, once.
  useEffect(() => {
    for (const t of visibleTerms) {
      if (t.status !== "interrupted" || started.current.has(t.id)) continue;
      started.current.add(t.id);
      void start(t.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleTerms.map((t) => `${t.id}:${t.status}`).join(",")]);

  // The agent sessions on screen, the focused pane's first: jin does not notify about them while you watch.
  const watching = [currentTerm, ...visibleTerms.filter((t) => t !== currentTerm)].filter((t): t is TerminalInfo => t?.kind === "agent").map((t) => t.id);
  useEffect(() => setVisibleTerminals(watching), [watching.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setVisibleTerminals([]), []);

  const confirm = useArmedConfirm();
  /** Before a tab closes: its pane shows its neighbour there instead. */
  const leave = (k: Key) => update((l, order) => leavePane(l, k, order));
  const closeTerm = async (t: TerminalInfo, confirmed = false) => {
    // A running agent session ends when its tab closes: the first click asks, the second closes.
    if (!confirmed && t.kind === "agent" && running(t) && !confirm.ask(termKey(t.id))) return;
    leave(termKey(t.id));
    setClosed((c) => new Set(c).add(t.id));
    if ((await act(`Couldn't close ${t.title}`, async () => (await closeTerminal(t.id), true))) === null) unhide(t.id);
    router.refresh();
  };
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = async (t: TerminalInfo, title: string) => {
    setRenaming(null);
    remember(await updateTerminal(t.id, { title }));
    router.refresh();
  };
  const archive = async (t: TerminalInfo) => {
    leave(termKey(t.id));
    setClosed((c) => new Set(c).add(t.id));
    if ((await act(`Couldn't archive ${t.title}`, () => updateTerminal(t.id, { archived: true }))) === null) unhide(t.id);
    router.refresh();
  };

  // ---------------------------------------------------------------- file actions
  // One editor per pane that shows a file; switching files in a pane keeps its editor (and each
  // file's model, so undo and scroll survive), as with one pane. `paneFile` says which file each
  // pane's editor has, for its typing and ⌘S.
  const editors = useRef(new Map<string, Parameters<OnMount>[0]>());
  const paneFile = useRef<Record<string, string>>({});
  paneFile.current = Object.fromEntries(paneIds.filter((p) => shown[p]?.startsWith("f:")).map((p) => [p, shown[p]!.slice(2)]));
  const pendingLine = useRef<{ path: string; line: number } | null>(null);
  const revealPending = useCallback(() => {
    const want = pendingLine.current;
    if (!want) return;
    const pane = Object.keys(paneFile.current).find((p) => paneFile.current[p] === want.path);
    const ed = pane ? editors.current.get(pane) : undefined;
    if (!ed) return;
    pendingLine.current = null;
    try {
      ed.revealLineInCenter(want.line);
      ed.setPosition({ lineNumber: want.line, column: 1 });
      ed.focus();
    } catch {
      // that pane's editor was just replaced
    }
  }, []);

  const openFile = useCallback(
    (p: string, line?: number) => {
      pendingLine.current = line ? { path: p, line } : null;
      if (Object.values(paneFile.current).includes(p)) requestAnimationFrame(revealPending);
      setFiles((f) => (f.includes(p) ? f : [...f, p]));
      setActive(fileKey(p));
    },
    [revealPending, setActive],
  );
  const showChanges = useCallback(() => {
    setChangesOpen(true);
    setActive("changes");
  }, [setActive]);
  const showGraph = useCallback(() => {
    setGraphOpen(true);
    setActive("graph");
  }, [setActive]);

  // Load a file the first time its tab is shown, in whichever pane.
  const filesLoading = useRef(new Set<string>());
  useEffect(() => {
    for (const p of visibleFiles) {
      if (docs[p] || filesLoading.current.has(p)) continue;
      filesLoading.current.add(p);
      void readFile(taskId, p).then((res) => {
        filesLoading.current.delete(p);
        setDocs((d) => ({ ...d, [p]: "error" in res ? { content: "", saved: "", error: res.error } : { content: res.content, saved: res.content } }));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleFiles.join("\n"), docs, taskId]);
  useEffect(() => {
    if (visibleFiles.some((p) => docs[p] && !docs[p]!.error)) requestAnimationFrame(revealPending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleFiles.join("\n"), docs, revealPending]);

  const dirty = (p: string) => {
    const d = docsRef.current[p];
    return Boolean(d && d.content !== d.saved);
  };
  const closeFile = (p: string, confirmed = false) => {
    if (!confirmed && dirty(p) && !confirm.ask(fileKey(p))) return;
    leave(fileKey(p));
    setFiles((f) => f.filter((x) => x !== p));
    setDocs((d) => {
      const { [p]: _, ...rest } = d;
      return rest;
    });
  };
  // What saving said, shown in the bar of that file's editor.
  const [note, setNote] = useState<{ path: string; text: string } | null>(null);
  const save = useCallback(
    async (p: string) => {
      const doc = docsRef.current[p];
      if (!doc || doc.error) return;
      try {
        await writeFile(taskId, p, doc.content);
        setDocs((d) => ({ ...d, [p]: { ...doc, saved: doc.content } }));
        setNote({ path: p, text: `saved ${base(p)}` });
      } catch (e) {
        setNote({ path: p, text: e instanceof Error ? e.message : String(e) });
      }
    },
    [taskId],
  );

  /** Split the tab's pane at `edge`, the tab moving into the new half. */
  const splitTab = (k: Key, edge: "right" | "bottom") => update((l, order) => splitPane(l, k, l.where[k] ?? l.focus, edge, order));
  // ⌘T a new agent session, ⌘W close the open tab (as its × does), ⌘1–9 a tab, ⌘\ split: all in the focused pane.
  const focusedTabs = paneTabs(view.focus);
  useTabShortcuts({
    count: focusedTabs.length,
    create: () => void create("agent"),
    select: (i) => focusedTabs[i] && setActive(focusedTabs[i]!),
    split: () => current && splitTab(current, "right"),
    close: () => {
      if (!current) return;
      if (current === "changes") {
        leave("changes");
        setChangesOpen(false);
      } else if (current === "graph") {
        leave("graph");
        setGraphOpen(false);
      } else if (current.startsWith("f:")) closeFile(current.slice(2));
      else {
        const t = terms.find((x) => termKey(x.id) === current);
        if (t) void closeTerm(t);
      }
    },
  });

  // ---------------------------------------------------------------- outside requests
  // The palette's finder opens files, and its commands open sessions, terminals and the diff.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ taskId: string; path: string; line?: number }>).detail;
      if (d.taskId === taskId) openFile(d.path, d.line);
    };
    const onNew = (e: Event) => {
      const d = (e as CustomEvent<{ taskId: string; kind: "agent" | "shell" }>).detail;
      if (d.taskId === taskId) void create(d.kind);
    };
    const onShow = (e: Event) => {
      const d = (e as CustomEvent<{ taskId: string; tab?: string }>).detail;
      if (d.taskId !== taskId) return;
      if (d.tab === "diff") showChanges();
      else if (d.tab === "graph") showGraph();
      else if (d.tab === "editor" && files.length) setActive(fileKey(files.at(-1)!));
      else if (d.tab === "terminal") {
        const shell = terms.filter((t) => t.kind === "shell").at(-1);
        if (shell) setActive(termKey(shell.id));
        else void create("shell");
      }
    };
    window.addEventListener("jin:open-file", onOpen);
    window.addEventListener("jin:new-tab", onNew);
    window.addEventListener("jin:show-pane-tab", onShow);
    return () => {
      window.removeEventListener("jin:open-file", onOpen);
      window.removeEventListener("jin:new-tab", onNew);
      window.removeEventListener("jin:show-pane-tab", onShow);
    };
  }, [taskId, openFile, showChanges, showGraph, create, files, terms]);

  // The tab switcher (⌘E) lists every tab and can bring one to front.
  const owner = `task:${scope}`;
  useEffect(() => {
    registerTabs(owner, [
      ...terms.map((t) => ({
        id: termKey(t.id),
        group: t.kind,
        label: t.title,
        detail: `${taskId} · ${t.kind === "agent" ? `${labelOf(t)} · ${AGENT_LABEL[fromTerminal(t.status)]}` : "shell"}`,
        activate: () => setActive(termKey(t.id)),
      })),
      { id: "room", group: "file" as const, label: "Room", detail: `${taskId} · agent room`, activate: () => setActive("room") },
      ...files.map((p) => ({ id: fileKey(p), group: "file" as const, label: base(p), detail: `${taskId} · ${p}`, activate: () => setActive(fileKey(p)) })),
    ]);
  }, [owner, terms, files, taskId]);
  useEffect(() => () => unregisterTabs(owner), [owner]);

  // ---------------------------------------------------------------- menus
  /** Every tab's pane items: split it off (right or down), or move it to the next pane. */
  const paneItems = (k: Key): MenuItem[] => {
    const pane = view.where[k];
    if (!pane || phone) return [];
    const alone = tabsIn(view, pane, tabs).length < 2;
    const next = nextPane(view, pane);
    return [
      { divider: true },
      { label: "Split right", icon: Columns2, hint: "⌘\\", disabled: alone, run: () => splitTab(k, "right") },
      { label: "Split down", icon: Rows2, disabled: alone, run: () => splitTab(k, "bottom") },
      ...(next ? [{ label: "Move to the next pane", icon: ArrowRightLeft, run: () => update((l, order) => move(l, k, next, order)) }] : []),
    ];
  };
  const termMenu = (t: TerminalInfo): MenuItem[] => [
    { label: "Rename", icon: Pencil, run: () => setRenaming(t.id) },
    {
      label: "Restart",
      icon: RotateCcw,
      run: async () => {
        setActive(termKey(t.id));
        started.current.add(t.id);
        remember(await restartTerminal(t.id));
      },
    },
    ...(t.kind === "agent"
      ? ([
          // Only Claude Code can start a new session from another's conversation.
          ...(t.agentSessionId && t.agent !== "codex" ? [{ label: "Fork", icon: GitFork, run: () => void fork(t) }] : []),
          { label: "Archive", icon: Archive, run: () => archive(t) },
          ...(t.agentSessionId ? [{ label: "Copy session id", icon: ClipboardCopy, run: () => void navigator.clipboard?.writeText(t.agentSessionId!) }] : []),
        ] satisfies MenuItem[])
      : []),
    ...paneItems(termKey(t.id)),
    { divider: true },
    { label: "Close", icon: X, ...(t.kind === "agent" && running(t) ? { danger: true, confirm: "Close and end the session?" } : {}), run: () => closeTerm(t, true) },
  ];
  const fileMenu = (p: string): MenuItem[] => [
    { header: p },
    { label: "Close", icon: X, ...(dirty(p) ? { danger: true, confirm: "Close without saving?" } : {}), run: () => closeFile(p, true) },
    {
      label: "Close other files",
      icon: XCircle,
      disabled: files.length < 2,
      ...(files.some((o) => o !== p && dirty(o)) ? { danger: true, confirm: "Close others, dropping unsaved changes?" } : {}),
      run: () => files.forEach((o) => o !== p && closeFile(o, true)),
    },
    { label: "Close all files", icon: XCircle, ...(files.some(dirty) ? { danger: true, confirm: "Close all, dropping unsaved changes?" } : {}), run: () => files.forEach((o) => closeFile(o, true)) },
    ...paneItems(fileKey(p)),
    { divider: true },
    { label: "Copy path", icon: ClipboardCopy, hint: "in the task", run: () => void navigator.clipboard?.writeText(p) },
  ];

  /** Right-click "+": bring back an archived agent session (it resumes where it left off). */
  const restoreMenu = async (e: React.MouseEvent) => {
    e.preventDefault();
    const point = { clientX: e.clientX, clientY: e.clientY };
    const items: MenuItem[] = [
      { label: `New ${agentLabel} session`, icon: Plus, run: () => void create("agent") },
      { label: "New terminal", icon: SquareTerminal, run: () => void create("shell") },
      { label: "New document", icon: FileText, run: () => void newDoc() },
      { label: "Agent room", icon: Users, run: () => openRoom() },
    ];
    const old = (await archivedTerminals(taskId).catch(() => [] as TerminalInfo[])).filter((t) => t.kind === "agent");
    if (old.length) {
      items.push({ divider: true }, { header: "Archived sessions" });
      for (const t of old)
        items.push({
          label: t.title,
          icon: ArchiveRestore,
          hint: new Date(t.createdAt).toLocaleDateString(),
          run: async () => {
            const back = await updateTerminal(t.id, { archived: false });
            unhide(back.id);
            remember(back);
            setActive(termKey(back.id));
            router.refresh();
          },
        });
    }
    openContextMenu(point, items);
  };

  // ---------------------------------------------------------------- render
  const closeButton = (k: Key, label: string, onClose: () => void, armedText: string) => (
    <button
      type="button"
      className={`file-tab-close ${confirm.armed === k ? "is-armed" : ""}`}
      aria-label={confirm.armed === k ? armedText : `Close ${label}`}
      title={confirm.armed === k ? armedText : `Close ${label}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      {confirm.armed === k ? "Close?" : <X size={12} />}
    </button>
  );

  // Dragging a tab onto a pane splits it (at an edge) or moves the tab there (its middle): PaneArea.
  // Not while a name is being edited in a tab: the drag would take the text selection.
  const editing = Boolean(renaming || roomRenaming || docRenaming);
  const tabDrag = (k: Key) =>
    phone || editing
      ? {}
      : {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.setData(TAB_MIME, k);
            e.dataTransfer.effectAllowed = "move";
            // After the drag has started: changing the page in dragstart cancels it in some browsers.
            setTimeout(() => setDragging(k), 0);
          },
          onDragEnd: () => setDragging(null),
        };
  const drop = (k: Key, pane: string, zone: Zone) => {
    setDragging(null);
    update((l, order) => (zone === "center" ? move(l, k, pane, order) : splitPane(l, k, pane, zone, order)));
  };

  /** One tab in a pane's bar: `on` when its pane shows it. */
  const tab = (k: Key, on: boolean) => {
    const show = () => (setActive(k), toBody());
    const cls = (extra = "") => `term-tab${extra}${on ? " is-active" : ""}`;
    const t = termOf(k);
    if (t)
      return (
        <div key={k} role="tab" tabIndex={0} aria-selected={on} className={cls()} title={t.kind === "agent" ? `${t.title} · ${labelOf(t)} · ${AGENT_LABEL[fromTerminal(t.status)]}` : `${t.title} · terminal`} onClick={show} onDoubleClick={() => setRenaming(t.id)} {...contextMenu(() => termMenu(t))} {...tabDrag(k)}>
          {t.kind === "agent" ? <StatusMark state={fromTerminal(t.status)} /> : <SquareTerminal size={13} className="tab-icon" />}
          {renaming === t.id ? <RenameInput value={t.title} label={`Rename ${t.title}`} onCancel={() => setRenaming(null)} onSave={(v) => void rename(t, v)} /> : <span className="term-tab-name">{t.title}</span>}
          {closeButton(k, t.title, () => void closeTerm(t), "Click again to close; the session ends")}
        </div>
      );
    if (k === "room")
      return (
        <div key={k} role="tab" tabIndex={0} aria-selected={on} className={cls(" is-closeless")} title={`${room.name ? `${room.name} · ` : ""}Agent room: several agents, each with a role, that you direct`} onClick={show} onDoubleClick={() => setRoomRenaming(true)} {...contextMenu(roomMenu)} {...tabDrag(k)}>
          {room.waiting > 0 ? <StatusMark state="needs-you" /> : room.working > 0 ? <StatusMark state="working" /> : <Users size={13} className="tab-icon" />}
          {roomRenaming ? <RenameInput value={roomName} label="Rename the room" onCancel={() => setRoomRenaming(false)} onSave={(v) => void saveRoomName(v)} /> : <span className="term-tab-name">{roomName}</span>}
          {!visible.includes("room") && room.lastSeq > roomSeen && <span className="dirty-dot" aria-label="new messages" title="New messages" />}
        </div>
      );
    if (k.startsWith("d:")) {
      const id = k.slice(2);
      const name = docTitles[id] || "Untitled";
      return (
        <div key={k} role="tab" tabIndex={0} aria-selected={on} className={cls()} title={`${name} · jin doc`} onClick={show} onDoubleClick={() => setDocRenaming(id)} onAuxClick={(e) => e.button === 1 && closeDoc(id)} onContextMenu={(e) => docTabMenu(e, id)} {...tabDrag(k)}>
          <FileText size={13} className="tab-icon" />
          {docRenaming === id ? <RenameInput value={name} label="Doc title" onSave={(v) => void renameDocTab(id, v)} onCancel={() => setDocRenaming(null)} /> : <span className="term-tab-name">{name}</span>}
          {closeButton(k, name, () => closeDoc(id), "Close")}
        </div>
      );
    }
    if (k.startsWith("f:")) {
      const p = k.slice(2);
      return (
        <div key={k} role="tab" tabIndex={0} aria-selected={on} className={cls()} title={p} onClick={show} onAuxClick={(e) => e.button === 1 && closeFile(p)} {...contextMenu(() => fileMenu(p))} {...tabDrag(k)}>
          <File size={13} className="tab-icon" />
          <span className="term-tab-name">{base(p)}</span>
          {dirty(p) && <span className="dirty-dot" aria-label="unsaved" />}
          {closeButton(k, base(p), () => closeFile(p), "Unsaved changes: click again to close without saving")}
        </div>
      );
    }
    const graph = k === "graph";
    return (
      <div key={k} role="tab" tabIndex={0} aria-selected={on} className={cls()} onClick={show} {...contextMenu(() => paneItems(k).slice(1))} {...tabDrag(k)}>
        {graph ? <Network size={13} className="tab-icon" /> : <GitCompare size={13} className="tab-icon" />}
        <span className="term-tab-name">{graph ? "Graph" : "Changes"}</span>
        {closeButton(k, graph ? "Graph" : "Changes", () => (leave(k), graph ? setGraphOpen(false) : setChangesOpen(false)), "Close")}
      </div>
    );
  };

  /** A pane's tab bar, and "+" for a new tab in it. */
  const tabBar = (pane: string) => (
    <>
      <div className="task-tabs" role="tablist" aria-label={`${taskId} tabs`}>
        {paneTabs(pane).map((k) => tab(k, shown[pane] === k))}
      </div>
      <NewTab
        agentLabel={agentLabel}
        agents={(agents?.agents ?? []).filter((a) => a.installed && !a.problem).sort((a, b) => Number(b.id === agents?.default) - Number(a.id === agents?.default))}
        onAgent={(agent) => (void create("agent", agent), toBody())}
        onShell={() => (void create("shell"), toBody())}
        onDoc={() => (void newDoc(), toBody())}
        onRoom={() => (openRoom(), toBody())}
        onRestore={(e) => void restoreMenu(e)}
      />
    </>
  );

  /** What a pane shows: its tab's body. `focused` takes the keyboard (a terminal's). */
  const body = (k: Key | null, pane: string, focused: boolean) => {
    const t = termOf(k);
    if (t)
      return running(t) ? (
        <Boundary label="The terminal" resetKey={t.id}>
          <TerminalView key={t.id} terminalId={t.id} wsBase={wsBase} active autoFocus={focused && !isPhone()} onState={(s) => s === "exited" && remember({ ...t, status: "exited" })} />
        </Boundary>
      ) : t.status === "exited" ? (
        <Empty
          place="pane"
          title={t.kind === "agent" ? `${labelOf(t)} exited` : "The shell exited"}
          action={
            <button type="button" className="button" onClick={() => void start(t.id)}>
              <Play size={13} /> {t.kind === "agent" && t.agentSessionId ? "Resume the conversation" : "Start again"}
            </button>
          }
        />
      ) : error ? (
        <Failed place="pane" message={error} />
      ) : (
        <Loading place="pane" label={t.kind === "agent" ? `Resuming ${labelOf(t)}…` : "Starting the shell…"} />
      );
    if (k?.startsWith("f:")) {
      const file = k.slice(2);
      const doc = docs[file];
      return (
        <div className="editor-main">
          <div className="editor-bar">
            <span className="editor-path">{file}</span>
            {note?.path === file && <span className="meta">{note.text}</span>}
            {doc && !doc.error && (
              <button type="button" className="button quiet small" onClick={() => void save(file)} disabled={doc.content === doc.saved}>
                Save
              </button>
            )}
          </div>
          {doc?.error ? (
            <Failed place="pane" message={doc.error} />
          ) : doc ? (
            <Editor
              height="100%"
              theme={editorTheme === "dark" ? "jin-dark" : "jin-light"}
              path={file}
              language={language(file)}
              value={doc.content}
              beforeMount={defineTheme}
              onMount={(editor, monaco) => {
                editors.current.set(pane, editor);
                editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                  const p = paneFile.current[pane];
                  if (p) void save(p);
                });
                revealPending();
              }}
              onChange={(v) => {
                const p = paneFile.current[pane];
                if (p) setDocs((d) => (d[p] ? { ...d, [p]: { ...d[p]!, content: v ?? "" } } : d));
              }}
              options={{ fontSize: 13, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", minimap: { enabled: false }, scrollBeyondLastLine: false, smoothScrolling: true, renderLineHighlight: "line", automaticLayout: true }}
            />
          ) : (
            <Loading place="pane" />
          )}
        </div>
      );
    }
    if (k?.startsWith("d:")) {
      const id = k.slice(2);
      const d = docData[id];
      if (!d) return <Loading place="pane" />;
      if ("error" in d) return <Failed place="pane" message={d.error} retry={() => setDocData(({ [id]: _, ...rest }) => rest)} />;
      return (
        <Boundary label="The doc" resetKey={id}>
          <DocPage key={id} embedded initial={d.doc} chat={d.chat} wsBase={d.wsBase} onTitle={(t) => (setDocTitles((x) => ({ ...x, [id]: t })), relabelSoon(id))} />
        </Boundary>
      );
    }
    if (k === "room")
      return (
        <div className="room-box">
          <Boundary label="The room" resetKey={scope}>
            <RoomPanel key={`${scope}:${roomEpoch}`} taskId={taskId} intent={roomIntent} onOpenDoc={openDocTab} onOpenChanges={showChanges} onOpenFile={openFile} onSeen={seeRoom} tabs={terms.filter((t) => t.kind === "agent" && !t.archived).map((t) => ({ id: t.id, title: t.title, agent: t.agent ?? "claude" }))} />
          </Boundary>
        </div>
      );
    if (k === "graph")
      return (
        <Boundary label="The graph" resetKey={scope}>
          <TaskGraph taskId={taskId} onOpenFile={openFile} />
        </Boundary>
      );
    if (k === "changes")
      return (
        <Boundary label="The changes" resetKey={scope}>
          <DiffView taskId={taskId} active />
        </Boundary>
      );
    return error ? <Failed place="pane" message={error} /> : <Empty place="pane" title="Nothing open">Open an agent session or a terminal with +, the agent room, or a file from the tree.</Empty>;
  };

  return (
    <section className="task-workspace" ref={root} aria-label={`Task ${taskId}`}>
      <header className="pane-header has-tabs task-bar">
        {/* The task's title first; the tabs are in their panes' bars (on a phone, here). */}
        {phone ? tabBar(paneIds[0]!) : <TaskLabel taskId={taskId} subtitle={subtitle} />}
        <div className="pane-actions">
          <TaskPRBadges taskId={taskId} prs={prs} />
          <div className="side-switch" role="tablist" aria-label="Right panel">
            <button type="button" role="tab" aria-selected={side === "files"} className={`button quiet icon-only${side === "files" ? " is-active" : ""}`} onClick={() => setSide("files")} title="Files" aria-label="Files">
              <FolderTree size={14} />
            </button>
            <button type="button" role="tab" aria-selected={side === "activity"} className={`button quiet icon-only${side === "activity" ? " is-active" : ""}`} onClick={() => setSide("activity")} title="Activity: its PRs, issue, and the Slack threads and Notion pages it follows" aria-label="Activity">
              <Activity size={14} />
            </button>
          </div>
          <button type="button" className="button quiet icon-only" onClick={showGraph} title="Graph: what the task's agents decided, did and found" aria-label="Show graph">
            <Network size={14} />
          </button>
          <button type="button" className="button quiet icon-only" onClick={showChanges} title="Changes: the task's uncommitted diff" aria-label="Show changes">
            <GitCompare size={14} />
          </button>
          <FilesToggle />
        </div>
        {/* A phone has no room for the label, PRs and icons: they are in this menu. */}
        <button
          type="button"
          className="button quiet icon-only task-more"
          title="More"
          aria-label="More"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openContextMenu({ clientX: r.right - 220, clientY: r.bottom + 4 }, [
              { header: `${taskId} · ${subtitle}` },
              { label: "Graph", icon: Network, hint: "decisions and checkpoints", run: () => (showGraph(), toBody()) },
              { label: "Changes", icon: GitCompare, hint: "uncommitted diff", run: () => (showChanges(), toBody()) },
              { label: `New ${agentLabel} session`, icon: Plus, run: () => (void create("agent"), toBody()) },
              { label: "New terminal", icon: SquareTerminal, run: () => (void create("shell"), toBody()) },
              { label: "New document", icon: FileText, run: () => (void newDoc(), toBody()) },
              { label: "Agent room", icon: Users, run: () => (openRoom(), toBody()) },
              ...(prs.length ? [{ divider: true } as const, ...prs.map((p) => ({ label: `${p.repo}#${p.number}`, icon: GitPullRequest, hint: p.title ?? undefined, run: () => void window.open(p.url, "_blank", "noopener") }))] : []),
              { divider: true },
              { label: "Copy task id", icon: ClipboardCopy, run: () => void navigator.clipboard?.writeText(taskId) },
            ]);
          }}
        >
          <MoreHorizontal size={18} />
        </button>
      </header>
      <div className="phone-switch task-phone-switch" role="tablist" aria-label="Task panes">
        <button type="button" role="tab" aria-selected={phonePane === "left"} className={phonePane === "left" ? "is-active" : ""} onClick={toBody}>
          {currentFile ? "Editor" : current === "changes" ? "Changes" : current === "graph" ? "Graph" : "Terminal"}
        </button>
        {(
          [
            ["files", "Files"],
            ["activity", "Activity"],
          ] as const
        ).map(([t, label]) => (
          <button key={t} type="button" role="tab" aria-selected={phonePane === "right" && side === t} className={phonePane === "right" && side === t ? "is-active" : ""} onClick={() => (setSide(t), setPhonePane("right"))}>
            {label}
          </button>
        ))}
      </div>

      <Panes
        id="task"
        defaultSplit={80}
        minLeft={480}
        minRight={180}
        toggle={false}
        labels={["The task", "Files and activity"]}
        phone={phonePane}
        onPhone={setPhonePane}
        phoneSwitch={false}
        left={
          <PaneArea
            layout={phone ? { ...view, root: { pane: view.focus } } : view}
            dragging={dragging}
            onFocus={(pane) => update((l) => focusPane(l, pane))}
            onResize={(path, pct) => update((l) => resize(l, path, pct))}
            onDrop={drop}
            renderPane={(pane, focused) => (
              <>
                {!phone && <div className="pane-header has-tabs task-bar tpane-bar">{tabBar(pane)}</div>}
                <div className="task-body">{body(shown[pane] ?? null, pane, focused)}</div>
              </>
            )}
          />
        }
        right={
          <Boundary label={side === "files" ? "Files" : "Activity"} resetKey={`${scope}:${side}`}>
            <TaskSidePanel tab={side} taskId={taskId} openPath={currentFile} onOpen={(p) => (openFile(p), toBody())} />
          </Boundary>
        }
      />
    </section>
  );
}

/**
 * "+": a session of this machine's default agent on click; hover to choose another installed agent
 * (Claude Code, Codex, pi, opencode), a terminal or a document instead; right-click for archived sessions.
 */
function NewTab({ agentLabel, agents, onAgent, onShell, onDoc, onRoom, onRestore }: { agentLabel: string; agents: { id: AgentId; label: string }[]; onAgent: (agent?: AgentId) => void; onShell: () => void; onDoc: () => void; onRoom: () => void; onRestore: (e: React.MouseEvent) => void }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), 180);
  };
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  // The menu is placed against the window, not the bar: a split pane clips what overflows it, and
  // a "+" by a divider would have its menu cut off. Kept inside the window at the right edge.
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const b = button.current?.getBoundingClientRect();
    const m = menu.current;
    if (!open || !b || !m) return;
    m.style.top = `${b.bottom + 4}px`;
    m.style.left = `${Math.max(8, Math.min(b.left, window.innerWidth - m.offsetWidth - 8))}px`;
  }, [open]);
  return (
    <div className="tab-new" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {/* A phone has no hover: a tap opens the menu (a session of the default agent is its first row). */}
      <button ref={button} type="button" className="term-tab-new" onClick={() => (isPhone() ? setOpen(true) : pick(() => onAgent())())} onContextMenu={onRestore} aria-label="New tab" aria-haspopup="menu" aria-expanded={open} title={`New ${agentLabel} session (hover for another agent, a terminal or a document; right-click for archived sessions)`}>
        <Plus size={14} />
      </button>
      {open && (
        <div ref={menu} className="tab-new-menu" role="menu" style={{ position: "fixed" }}>
          {agents.length ? (
            agents.map((a, i) => (
              <button key={a.id} type="button" role="menuitem" onClick={pick(() => onAgent(a.id))}>
                <ThermalMark size={13} animated={false} variant="blob" /> {a.label} session
                {i === 0 && <span className="meta tab-new-default">default</span>}
              </button>
            ))
          ) : (
            <button type="button" role="menuitem" onClick={pick(() => onAgent())}>
              <ThermalMark size={13} animated={false} variant="blob" /> {agentLabel} session
            </button>
          )}
          <button type="button" role="menuitem" onClick={pick(onShell)}>
            <SquareTerminal size={13} /> Terminal
          </button>
          <button type="button" role="menuitem" onClick={pick(onDoc)} title="A jin doc for this task (a spec, plan or notes); its Claude Code can read it">
            <FileText size={13} /> Document
          </button>
          <button type="button" role="menuitem" onClick={pick(onRoom)} title="The task's agent room: a designer, an engineer and a reviewer (or your own), each taking a turn when you @-mention it">
            <Users size={13} /> Agent room
          </button>
        </div>
      )}
    </div>
  );
}

/** Show or hide the file tree on the right (remembered with the rest of the layout). */
function FilesToggle() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const sync = () => setHidden(Boolean(readLayout().asideHidden?.task));
    sync();
    window.addEventListener("jin-layout", sync);
    return () => window.removeEventListener("jin-layout", sync);
  }, []);
  return (
    <button
      type="button"
      className="button quiet icon-only"
      onClick={() => updateLayout((l) => ({ ...l, asideHidden: { ...l.asideHidden, task: !l.asideHidden?.task } }))}
      title={hidden ? "Show the side panel" : "Hide the side panel"}
      aria-label={hidden ? "Show the side panel" : "Hide the side panel"}
    >
      {hidden ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />}
    </button>
  );
}
