"use client";
import { ArrowUp, AtSign, Check, Copy, CornerDownRight, Eye, FileCode, FileText, GitCompare, GitPullRequest, Hash, ListChecks, Lock, LockOpen, MoreHorizontal, PanelRightClose, PanelRightOpen, Pencil, Pin, PinOff, Plus, RotateCcw, Route, RouteOff, SlidersHorizontal, Square, SquareKanban, SquareTerminal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { addRoomTab, answerRoomQuestion, closeRoomThread, decideRoomApproval, decideRoomRequest, deleteRoomMessage, editRoomThread, getRoom, openRoomThread, pinRoomMessage, postRoomMessage, readRoomThread, removeRoomTab, reopenRoomThread, roomAgentAction, roomAgentEvents, roomTagOptions, saveRoomAgent, setRoomRouting, steerRoomAgent, type RoomTag } from "@/lib/actions";
import type { RoomAgent, RoomApproval, RoomQuestion, RoomMember, RoomMessage, RoomProfile, RoomRequest, RoomRouting, RoomThread, SessionEvent } from "@/lib/daemon";
import { openContextMenu, type MenuItem } from "../ContextMenu";
import { Markdown } from "../Markdown";
import { ApprovalRow, approvalCommand, approvalTitle } from "../Approvals";
import { toItems, toTurns, Transcript, TurnView, type Turn } from "../Transcript";
import { AGENT_LABEL, fromRoom } from "@/lib/agent-state";
import { AgentGlob, globState } from "@/components/AgentGlob";
import { ModelSelect } from "../ModelPicker";
import { effortsOf, harnessLabel, modelLabel, useHarnesses, hasFast } from "@/lib/harnesses";
import { readLayout, updateLayout } from "@/lib/layout";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const busy = (a: RoomAgent) => a.state === "running" || a.state === "waiting_approval" || a.state === "queued";

/** The agents a message names, in order (as the daemon reads it): @all is everyone. */
function named(text: string, agents: RoomAgent[]): RoomAgent[] {
  const out: RoomAgent[] = [];
  for (const m of text.matchAll(/(^|[^\w@/.])@([a-z][\w-]*)/gi)) {
    const h = m[2]!.toLowerCase();
    for (const a of h === "all" || h === "everyone" ? agents : agents.filter((x) => x.handle === h)) if (!out.includes(a)) out.push(a);
  }
  return out;
}

const STATE = (s: RoomAgent["state"]) => AGENT_LABEL[fromRoom(s)];

type Side = { view: "roster" } | { view: "edit"; id: string | null } | { view: "activity"; id: string } | { view: "thread"; no: number | null } | { view: "close"; no: number } | { view: "routing" };

/** An agent tab of the task that can be added to the room. */
export type RoomTab = { id: string; title: string; agent: string | null };
const threadKey = (taskId: string) => `jin.room.thread:${taskId}`;
/** The thread rail's width, dragged by its edge; the same in every room. */
const RAIL_KEY = "jin.room.threadsWidth";
const RAIL = { min: 150, max: 380, initial: 200 };
const clampRail = (w: number) => Math.round(Math.min(RAIL.max, Math.max(RAIL.min, w)));

/**
 * A task's agent room: you, several agents (each with a role), and the terminal tabs you add, in
 * threads you open (each with what may and may not be discussed in it). An agent takes a turn
 * only when you @-mention it, in a thread; it is given what it has not read there, and of the
 * others only what they said last (their steps stay in their own sessions: the eye shows you
 * them). A tab reads and posts through jin's tools when you ask it: a mention only marks it.
 */
export function RoomPanel({ taskId, intent, onOpenDoc, onOpenChanges, onOpenFile, onSeen, tabs = [] }: { /** Open a file of the task (as a tab). */ onOpenFile?: (path: string) => void; /** Show the task's diff (what a writer's turn changed). */ onOpenChanges?: () => void; taskId: string; /** Asked from the Room tab's menu: open the new-agent form (n changes each time). */ intent?: { n: number; action: "add-agent" } | null; /** Open a jin doc (as a tab of the task). */ onOpenDoc?: (id: string) => void; /** The last message shown (the tab's unread mark follows it). */ onSeen?: (seq: number) => void; /** The task's agent tabs, to add to the room. */ tabs?: RoomTab[] }) {
  const [agents, setAgents] = useState<RoomAgent[]>([]);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [threads, setThreads] = useState<RoomThread[]>([]);
  // The thread you are in (remembered per task; General when it is gone).
  const [thread, setThreadState] = useState(1);
  const threadNow = useRef(1);
  const [railW, setRailW] = useState(() => {
    try {
      const w = Number(localStorage.getItem(RAIL_KEY));
      return w ? clampRail(w) : RAIL.initial;
    } catch {
      return RAIL.initial;
    }
  });
  const [briefOpen, setBriefOpen] = useState(false);
  const dragRail = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startW = railW;
    let w = startW;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      w = clampRail(startW + ev.clientX - startX);
      setRailW(w);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      try {
        localStorage.setItem(RAIL_KEY, String(w));
      } catch {}
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  useEffect(() => {
    try {
      const n = Number(localStorage.getItem(threadKey(taskId)));
      if (n > 1) (threadNow.current = n), setThreadState(n);
    } catch {}
  }, [taskId]);
  const setThread = (n: number) => {
    threadNow.current = n;
    setThreadState(n);
    try {
      localStorage.setItem(threadKey(taskId), String(n));
    } catch {}
  };
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [pinned, setPinned] = useState<RoomMessage[]>([]);
  const [approvals, setApprovals] = useState<RoomApproval[]>([]);
  const [questions, setQuestions] = useState<RoomQuestion[]>([]);
  const [requests, setRequests] = useState<RoomRequest[]>([]);
  const [routes, setRoutes] = useState<RoomRouting>({ routing: null });
  const routing = routes.routing ?? null;
  const registry = useHarnesses();
  // A message of yours the router is still placing: read again from it until its chip is on it (or a while passed).
  const awaitRoute = useRef<{ seq: number; until: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<Side>({ view: "roster" });
  const last = useRef(0);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const refresh = useCallback(async () => {
    const asked = threadNow.current;
    const waiting = awaitRoute.current && Date.now() < awaitRoute.current.until ? awaitRoute.current : null;
    const r = await getRoom(taskId, waiting ? Math.min(last.current, waiting.seq - 1) : last.current, asked);
    if ("error" in r) {
      // The thread you were in is gone (the room was started over): back to General.
      if (asked !== 1 && /no thread/.test(r.error)) return setThread(1);
      return setError(r.error);
    }
    // You moved to another thread while this was on its way.
    if (asked !== threadNow.current) return;
    setError(null);
    setLoaded(true);
    setAgents(r.agents);
    setMembers(r.members ?? []);
    setThreads(r.threads ?? []);
    setPinned(r.pinned);
    setApprovals(r.approvals);
    setQuestions(r.questions ?? []);
    setRequests(r.requests ?? []);
    setRoutes({ routing: r.routing ?? null, routingHarness: r.routingHarness ?? null, routingModel: r.routingModel ?? null, routingFast: r.routingFast ?? true, routingRules: r.routingRules ?? "" });
    if (waiting && (r.messages.find((x) => x.seq === waiting.seq)?.refs ?? []).some((x) => x.kind === "routed")) awaitRoute.current = null;
    if (r.messages.length) {
      last.current = Math.max(last.current, r.lastSeq);
      // A message read again (its chips came later) replaces the one shown.
      const fresh = new Map(r.messages.map((x) => [x.seq, x]));
      setMessages((m) => {
        const have = new Set(m.map((x) => x.seq));
        const changed = m.some((x) => fresh.has(x.seq) && JSON.stringify(fresh.get(x.seq)!.refs) !== JSON.stringify(x.refs));
        const added = r.messages.filter((x) => !have.has(x.seq));
        if (!changed && !added.length) return m;
        return [...m.map((x) => (changed && fresh.has(x.seq) ? fresh.get(x.seq)! : x)), ...added].sort((a, b) => a.seq - b.seq);
      });
    }
  }, [taskId]);

  useEffect(() => {
    last.current = 0;
    setMessages([]);
    setLoaded(false);
    stick.current = true;
    void refresh();
    return undefined;
  }, [refresh, thread]);
  // What you see in a thread is read for you (its unread count follows).
  const readUpTo = useRef(0);
  useEffect(() => {
    const top = messages.filter((m) => m.kind === "message" && m.author !== "you").at(-1)?.seq ?? 0;
    if (top <= readUpTo.current || document.visibilityState !== "visible") return;
    readUpTo.current = top;
    void readRoomThread(taskId, thread, top);
    setThreads((ts) => ts.map((t) => (t.no === thread ? { ...t, unread: 0 } : t)));
  }, [messages, taskId, thread]);
  useEffect(() => {
    readUpTo.current = 0;
  }, [thread]);
  // Read again every second and a half while it is on screen; faster while an agent works (its reply forms as you watch).
  const anyWorking = agents.some((a) => a.state === "running");
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), anyWorking ? 600 : 1500);
    return () => clearInterval(t);
  }, [refresh, anyWorking]);

  // New messages keep the log at its end, unless you scrolled up to read.
  useEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, agents.map((a) => `${a.state}${a.draft?.length ?? 0}`).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (intent?.action === "add-agent") setSide({ view: "edit", id: null });
  }, [intent?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (messages.length) onSeen?.(messages.at(-1)!.seq);
  }, [messages.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Esc closes the profile form or the steps view.
  useEffect(() => {
    if (side.view === "roster") return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && setSide({ view: "roster" });
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [side.view]);
  const [copied, setCopied] = useState<number | null>(null);
  const copyText = (m: RoomMessage) => {
    void navigator.clipboard?.writeText(m.text);
    setCopied(m.seq);
    setTimeout(() => setCopied((c) => (c === m.seq ? null : c)), 1200);
  };

  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const working = agents.filter(busy);
  const pinnedSeqs = useMemo(() => new Set(pinned.map((p) => p.seq)), [pinned]);

  const togglePin = async (m: RoomMessage) => {
    const on = !pinnedSeqs.has(m.seq);
    setPinned((p) => (on ? [...p, m].sort((a, b) => a.seq - b.seq) : p.filter((x) => x.seq !== m.seq)));
    const r = await pinRoomMessage(taskId, m.seq, on);
    if ("error" in r) setError(r.error);
  };

  const act = async (a: RoomAgent, action: "remove" | "stop" | "fresh" | "continue") => {
    const r = await roomAgentAction(taskId, a.id, action);
    if ("error" in r) setError(r.error);
    void refresh();
  };

  const current = threads.find((t) => t.no === thread) ?? null;
  useEffect(() => setBriefOpen(false), [thread]);
  const memberOf = useMemo(() => new Map(members.map((m) => [`tab:${m.terminalId}`, m])), [members]);
  const addable = tabs.filter((t) => t.agent && !members.some((m) => m.terminalId === t.id));
  const removeMessage = async (m: RoomMessage) => {
    setMessages((ms) => ms.filter((x) => x.seq !== m.seq));
    const r = await deleteRoomMessage(taskId, m.seq);
    if ("error" in r) setError(r.error);
  };
  const messageMenu = (m: RoomMessage): MenuItem[] => [
    { label: "Copy", icon: Copy, run: () => copyText(m) },
    { label: pinnedSeqs.has(m.seq) ? "Unpin" : "Pin as a decision", icon: pinnedSeqs.has(m.seq) ? PinOff : Pin, run: () => void togglePin(m) },
    { divider: true },
    { label: "Delete", icon: Trash2, danger: true, confirm: "Delete this message? Who already read it keeps what they read.", run: () => void removeMessage(m) },
  ];
  const addTab = async (t: RoomTab) => {
    const r = await addRoomTab(taskId, t.id);
    if ("error" in r) setError(r.error);
    void refresh();
  };
  const removeTab = async (m: RoomMember) => {
    const r = await removeRoomTab(taskId, m.terminalId);
    if ("error" in r) setError(r.error);
    void refresh();
  };
  const reopen = async (no: number) => {
    const r = await reopenRoomThread(taskId, no);
    if ("error" in r) setError(r.error);
    void refresh();
  };

  // The roster may be collapsed to a rail; a form or an agent's steps in its place keeps the full width.
  const showsRoster = side.view === "roster" || (side.view === "activity" && !byId.get(side.id));
  const composer = useRef<{ insert: (handle: string) => void }>(null);
  const agentMenu = (a: RoomAgent): MenuItem[] => [
    { label: `Mention @${a.handle}`, icon: AtSign, run: () => composer.current?.insert(a.handle) },
    { label: "What it did", icon: Eye, hint: "its own steps", run: () => setSide({ view: "activity", id: a.id }) },
    { label: "Edit profile", icon: Pencil, run: () => setSide({ view: "edit", id: a.id }) },
    { divider: true },
    ...(a.cutOff ? [{ label: "Continue its turn", icon: CornerDownRight, hint: "cut off by a restart", run: () => act(a, "continue") }] : []),
    ...(a.state === "running" || a.state === "waiting_approval" ? [{ label: "Stop its turn", icon: Square, run: () => act(a, "stop") }] : []),
    { label: "Fresh start", icon: RotateCcw, hint: "a new session", disabled: busy(a), run: () => act(a, "fresh") },
    { label: "Remove from the room", icon: Trash2, danger: true, confirm: `Remove @${a.handle}? Its messages stay.`, disabled: busy(a), run: () => act(a, "remove") },
  ];

  return (
    <div className={`room has-threads ${showsRoster ? "is-roster" : side.view === "activity" ? "is-wide-side" : ""}`} style={{ "--threads-w": `${railW}px` } as React.CSSProperties}>
      <div
        className="room-threads-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the threads"
        aria-valuemin={RAIL.min}
        aria-valuemax={RAIL.max}
        aria-valuenow={railW}
        tabIndex={0}
        onPointerDown={dragRail}
        onDoubleClick={() => {
            setRailW(RAIL.initial);
            try {
              localStorage.removeItem(RAIL_KEY);
            } catch {}
          }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const w = clampRail(railW + (e.key === "ArrowRight" ? 16 : -16));
          setRailW(w);
          try {
            localStorage.setItem(RAIL_KEY, String(w));
          } catch {}
        }}
        title="Drag to resize; double-click to reset"
      />
      <nav className="room-threads" aria-label="Threads">

        <div className="room-side-head">
          <span>Threads</span>
          <button type="button" className="nav-section-action" onClick={() => setSide({ view: "thread", no: null })} title="Open a thread" aria-label="Open a thread">
            <Plus size={14} />
          </button>
        </div>
        <ul className="room-thread-list">
          {threads.map((t) => (
            <li key={t.no}>
              <button type="button" className={`room-thread${t.no === thread ? " is-current" : ""}${t.closedAt ? " is-closed" : ""}`} onClick={() => t.no !== thread && (setThread(t.no), setSide({ view: "roster" }))} title={[t.title, t.description, t.rules && `Rules: ${t.rules}`].filter(Boolean).join("\n\n")}>
                {t.closedAt ? <Lock size={12} className="room-thread-mark" /> : <Hash size={12} className="room-thread-mark" />}
                <span className="room-thread-title">{t.title}</span>
                {t.unread > 0 && t.no !== thread && <span className="room-thread-unread">{t.unread}</span>}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="room-main">
        {current && (
          <>
          <header className="room-thread-head">
            <span className="room-thread-name">
              <Hash size={13} /> <span className="room-thread-title">{current.title}</span>
              {current.closedAt && <span className="room-thread-tag">closed</span>}
            </span>
            <div className="room-thread-actions">
              <button type="button" className="button quiet small" onClick={() => setSide({ view: "thread", no: current.no })} title="Change its title, what it is about, or its rules">
                <Pencil size={12} /> Edit
              </button>
              {current.no !== 1 &&
                (current.closedAt ? (
                  <button type="button" className="button quiet small" onClick={() => void reopen(current.no)}>
                    <LockOpen size={12} /> Reopen
                  </button>
                ) : (
                  <button type="button" className="button quiet small" onClick={() => setSide({ view: "close", no: current.no })} title="Close it: no new posts; say what it concluded">
                    <Lock size={12} /> Close
                  </button>
                ))}
            </div>
          </header>
          {(current.description || current.rules || (current.closedAt && current.conclusion)) && (
            <div className={`room-thread-brief${briefOpen ? " is-open" : ""}`} onClick={() => setBriefOpen((o) => !o)} title={briefOpen ? "Show less" : "Show all"}>
              {current.description && <span className="room-thread-about">{current.description}</span>}
              {current.rules && (
                <span className="room-thread-rules">
                  <strong>Rules</strong> {current.rules}
                </span>
              )}
              {current.closedAt && current.conclusion && (
                <span className="room-thread-rules">
                  <strong>Conclusion</strong> {current.conclusion}
                </span>
              )}
            </div>
          )}
          </>
        )}
        <div
          className="room-log"
          data-scroll="y"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {loaded && !messages.length && thread !== 1 && (
            <div className="room-empty">
              <p className="room-empty-title">Nothing here yet</p>
              <p>@ an agent to give it a turn in this thread, or ask a tab you added to read the room and post here.</p>
            </div>
          )}
          {loaded && !messages.length && thread === 1 && (
            <div className="room-empty">
              <p className="room-empty-title">The agent room</p>
              <p>
                Each agent has a role and works in this task. One takes a turn when you @-mention it, or when another agent asks for it and you approve; the others see just its final reply. Name several to hear from each: readers answer at the same time; with a writer they go in the order you name them.
              </p>
              <p className="room-empty-handles">
                {agents.map((a) => (
                  <button key={a.id} type="button" className="room-handle" data-color={a.color} onClick={() => composer.current?.insert(a.handle)} title={a.brief}>
                    @{a.handle}
                  </button>
                ))}
              </p>
            </div>
          )}
          {messages.map((m) =>
            m.kind === "note" ? (
              <p key={m.seq} className="room-note">
                <span>{m.text}</span>
                <Refs refs={m.refs} onOpenDoc={onOpenDoc} onOpenChanges={onOpenChanges} onOpenFile={onOpenFile} />
              </p>
            ) : (
              <article key={m.seq} id={`room-msg-${m.seq}`} className={`room-msg ${m.author === "you" ? "is-you" : ""} ${m.author.startsWith("tab:") ? "is-tab" : ""}`} data-color={byId.get(m.author)?.color ?? (m.author === "you" || m.author.startsWith("tab:") ? undefined : "gone")} onContextMenu={(e) => openContextMenu(e, messageMenu(m))}>
                <header className="room-msg-head">
                  {m.author === "you" ? (
                    <AgentGlob id="you" color="you" size={22} animated={false} />
                  ) : m.author.startsWith("tab:") ? (
                    <span className="room-tab-mark" title="A terminal tab you added to the room">
                      <SquareTerminal size={13} />
                    </span>
                  ) : (
                    <AgentGlob id={m.author} color={byId.get(m.author)?.color ?? "gone"} size={22} state={byId.get(m.author) ? globState(fromRoom(byId.get(m.author)!.state)) : "idle"} animated={byId.has(m.author)} />
                  )}
                  <span className="room-msg-name">{m.author === "you" ? "You" : m.authorName}</span>
                  {m.authorHandle && <span className="meta">@{m.authorHandle}</span>}
                  {m.author.startsWith("tab:") && <span className="meta">{memberOf.get(m.author)?.agent ?? "tab"}</span>}
                  <span className="meta">{clock(m.at)}</span>
                  <button type="button" className="room-pin" onClick={() => copyText(m)} title="Copy" aria-label="Copy the message">
                    {copied === m.seq ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                  <button type="button" className={`room-pin ${pinnedSeqs.has(m.seq) ? "is-on" : ""}`} onClick={() => void togglePin(m)} title={pinnedSeqs.has(m.seq) ? "Unpin" : "Pin as a decision"} aria-label={pinnedSeqs.has(m.seq) ? "Unpin" : "Pin"}>
                    {pinnedSeqs.has(m.seq) ? <PinOff size={12} /> : <Pin size={12} />}
                  </button>
                  <button type="button" className="room-pin" onClick={(e) => openContextMenu(e, messageMenu(m))} title="More" aria-label="More">
                    <MoreHorizontal size={12} />
                  </button>
                </header>
                <div className="room-msg-body">
                  {m.author === "you" ? <YourText text={m.text} agents={agents} refs={m.refs} /> : <Markdown content={m.text} />}
                  <Refs refs={m.refs} onOpenDoc={onOpenDoc} onOpenChanges={onOpenChanges} onOpenFile={onOpenFile} />
                </div>
              </article>
            ),
          )}
          {working.map((a) => (
            <LiveTurn key={a.id} taskId={taskId} agent={a} onWatch={() => setSide({ view: "activity", id: a.id })} onStop={() => void act(a, "stop")} />
          ))}
        </div>

        <div className="composer-area">
          {error && <p className="machine-error">{error}</p>}
          {questions.length > 0 && (
            <section className="room-questions" aria-label="Questions for you">
              {questions.map((q) => (
                <RoomQuestionCard
                  key={q.id}
                  question={q}
                  agent={byId.get(q.agentId)}
                  onAnswer={async (answers) => {
                    const r = await answerRoomQuestion(taskId, q.id, answers);
                    if ("error" in r) setError(r.error);
                    await refresh();
                  }}
                />
              ))}
            </section>
          )}
          {approvals.length + requests.length > 0 && (
            <section className="approvals approval-drawer" aria-label="Approvals">
              <ul className="approval-list">
                {approvals.map((p) => (
                  <RoomApprovalRow key={p.id} approval={p} agent={byId.get(p.agentId)} onDecide={async (d) => (await decideRoomApproval(taskId, p.id, d), void refresh())} />
                ))}
                {requests.map((r) => (
                  <RoomRequestRow
                    key={`req:${r.seq}`}
                    request={r}
                    elsewhere={r.thread !== thread ? (threads.find((t) => t.no === r.thread)?.title ?? `#${r.thread}`) : null}
                    onDecide={async (d) => {
                      const m = await decideRoomRequest(taskId, r.seq, d);
                      if ("error" in m) setError(m.error);
                      else setMessages((ms) => ms.map((x) => (x.seq === m.seq ? m : x)));
                      await refresh();
                    }}
                  />
                ))}
              </ul>
            </section>
          )}
          {current?.closedAt ? (
            <p className="room-closed">
              <Lock size={12} /> This thread is closed: it takes no new posts.{" "}
              <button type="button" className="button quiet small" onClick={() => void reopen(current.no)}>
                Reopen
              </button>
            </p>
          ) : (
          <Composer
            ref={composer}
            taskId={taskId}
            agents={agents}
            members={members}
            threadTitle={current?.title ?? "General"}
            routing={routing}
            onToggleRouting={async () => {
              const r = await setRoomRouting(taskId, { routing: !routing });
              if ("error" in r) return setError(r.error);
              setRoutes(r);
            }}
            onSend={async (text, route) => {
              const r = await postRoomMessage(taskId, text, thread, route);
              if ("error" in r) return setError(r.error), false;
              if (route && routing && !named(text, agents).length && !members.some((m) => new RegExp(`(^|[^\\w@/.])@${m.handle}\\b`, "i").test(text))) awaitRoute.current = { seq: r.seq, until: Date.now() + 60_000 };
              stick.current = true;
              await refresh();
              return true;
            }}
          />
          )}
        </div>
      </div>

      <aside className="room-side" aria-label="Agents">
        {side.view === "thread" ? (
          <ThreadForm
            taskId={taskId}
            thread={side.no ? (threads.find((t) => t.no === side.no) ?? null) : null}
            onDone={(no) => {
              setSide({ view: "roster" });
              if (no) setThread(no);
              void refresh();
            }}
          />
        ) : side.view === "close" ? (
          <CloseForm
            taskId={taskId}
            thread={threads.find((t) => t.no === side.no) ?? null}
            onDone={() => {
              setSide({ view: "roster" });
              void refresh();
            }}
          />
        ) : side.view === "edit" ? (
          <ProfileForm taskId={taskId} agent={side.id ? (byId.get(side.id) ?? null) : null} onDone={() => (setSide({ view: "roster" }), void refresh())} />
        ) : side.view === "routing" ? (
          <RoutingForm taskId={taskId} routes={routes} onDone={() => (setSide({ view: "roster" }), void refresh())} />
        ) : side.view === "activity" && byId.get(side.id) ? (
          <AgentActivity taskId={taskId} agent={byId.get(side.id)!} onClose={() => setSide({ view: "roster" })} />
        ) : (
          <>
            <div className="room-side-head">
              <span>
                Agents <span className="room-runs">run when you @ them</span>
              </span>
              <button type="button" className="nav-section-action" onClick={() => setSide({ view: "edit", id: null })} title="Add an agent" aria-label="Add an agent">
                <Plus size={14} />
              </button>
              <AgentsToggle />
            </div>
            <ul className="room-roster">
              {agents.map((a) => (
                <li key={a.id} className="room-agent" data-color={a.color} onContextMenu={(e) => openContextMenu(e, agentMenu(a))}>
                  <button type="button" className="room-agent-main" onClick={() => composer.current?.insert(a.handle)} title={`Mention @${a.handle}\n\n${a.brief}`}>
                    <AgentGlob id={a.id} color={a.color} size={30} state={globState(fromRoom(a.state))} />
                    <span className="room-agent-text">
                      <span className="room-agent-name">
                        {a.name} <span className="meta">@{a.handle}</span>
                      </span>
                      <span className={`meta room-agent-state is-${fromRoom(a.state)}`}>
                        {a.access === "writer" ? "writes code" : "read-only"} · {STATE(a.state)}
                        {a.queued > 0 && a.state !== "queued" ? ` · ${a.queued} queued` : ""}
                        {a.cutOff ? " · cut off by a restart" : ""}
                      </span>
                    </span>
                  </button>
                  {a.cutOff && (
                    <button type="button" className="button small room-agent-continue" onClick={() => void act(a, "continue")} title="Carry on the turn jin's restart cut off, in the thread it was answering in" aria-label={`Continue ${a.name}'s turn`}>
                      Continue
                    </button>
                  )}
                  <button type="button" className="button quiet icon-only room-agent-more" onClick={(e) => openContextMenu(e, agentMenu(a))} aria-label={`${a.name}: more`} title="More">
                    <MoreHorizontal size={14} />
                  </button>
                </li>
              ))}
            </ul>
            <div className="room-side-head">
              <span>
                Tabs <span className="room-runs">read when you ask them</span>
              </span>
              {addable.length > 0 && (
                <button
                  type="button"
                  className="nav-section-action"
                  onClick={(e) => openContextMenu(e, addable.map((t) => ({ label: t.title, icon: SquareTerminal, hint: t.agent ?? undefined, run: () => void addTab(t) })))}
                  title="Add a tab: it can read and post in the room's threads when you ask it"
                  aria-label="Add a tab"
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            {members.length ? (
              <ul className="room-roster">
                {members.map((m) => (
                  <li key={m.terminalId} className="room-agent is-tab">
                    <button type="button" className="room-agent-main" onClick={() => composer.current?.insert(m.handle)} title={`Mention @${m.handle}: marks the message for it. It reads the room when you ask it in its tab ("check the room").`}>
                      <span className="room-tab-mark is-big">
                        <SquareTerminal size={15} />
                      </span>
                      <span className="room-agent-text">
                        <span className="room-agent-name">
                          {m.name} <span className="meta">@{m.handle}</span>
                        </span>
                        <span className="meta room-agent-state">{m.agent ?? "agent"} · reads when asked</span>
                      </span>
                    </button>
                    <button type="button" className="button quiet icon-only room-agent-more" onClick={() => void removeTab(m)} aria-label={`Take ${m.name} out of the room`} title="Take it out of the room">
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="meta room-tabs-empty">{addable.length ? "Add an agent tab with +: it reads and posts in threads through jin's room tools, when you ask it." : "Open an agent tab to add it here."}</p>
            )}
            {routing !== null && (
              <>
                <div className="room-side-head">
                  <span>
                    Routing <span className="room-runs">when you @ nobody</span>
                  </span>
                  <button type="button" className="nav-section-action" onClick={() => setSide({ view: "routing" })} title="Set up routing: on or off, the model that picks, your own rules" aria-label="Set up routing">
                    <SlidersHorizontal size={14} />
                  </button>
                </div>
                <p className="meta room-tabs-empty">
                  {!routing ? "Off: a message that names nobody runs nobody." : `${routes.routingModel ? modelLabel(registry, routes.routingHarness, routes.routingModel) : routes.routingHarness ? harnessLabel(routes.routingHarness) : "Haiku, a small model,"} picks who answers${routes.routingFast !== false && hasFast(registry, routes.routingHarness, routes.routingModel) ? ", in fast mode," : ","} from their roles and the thread${routes.routingRules ? ", by your rules:" : "."}`}
                </p>
                {routing && routes.routingRules && (
                  <p className="meta room-tabs-empty room-routing-rules" title={routes.routingRules}>
                    {routes.routingRules}
                  </p>
                )}
              </>
            )}
            {pinned.length > 0 && (
              <>
                <div className="room-side-head">
                  <span>Pinned</span>
                </div>
                <ul className="room-pins">
                  {pinned.map((m) => (
                    <li key={m.seq}>
                      <button type="button" onClick={() => document.getElementById(`room-msg-${m.seq}`)?.scrollIntoView({ block: "center", behavior: "smooth" })} title={m.text}>
                        <span className="meta">{m.author === "you" ? "You" : m.authorName}</span>
                        <span className="room-pin-text">{m.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

/** Collapse the room's agents to a rail of their marks, as the sidebar does; remembered for every room. */
function AgentsToggle() {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const sync = () => setCollapsed(Boolean(readLayout().roomAgentsCollapsed));
    sync();
    window.addEventListener("jin-layout", sync);
    return () => window.removeEventListener("jin-layout", sync);
  }, []);
  const label = collapsed ? "Expand the agents" : "Collapse the agents";
  return (
    <button type="button" className="nav-section-action room-side-toggle" onClick={() => updateLayout((l) => ({ ...l, roomAgentsCollapsed: !l.roomAgentsCollapsed }))} title={label} aria-label={label} aria-expanded={!collapsed}>
      {collapsed ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />}
    </button>
  );
}

/** What a turn made or changed: its docs, one chip each (opens the doc). */
const TAG_ICON = { pr: GitPullRequest, issue: SquareKanban, task: ListChecks, doc: FileText, file: FileCode } as const;

function Refs({ refs, onOpenDoc, onOpenChanges, onOpenFile }: { refs: RoomMessage["refs"]; onOpenDoc?: (id: string) => void; onOpenChanges?: () => void; onOpenFile?: (path: string) => void }) {
  if (!refs?.length) return null;
  return (
    <span className="room-refs">
      {refs.map((r) =>
        r.kind === "file" ? (
          <button key={`file:${r.path}`} type="button" className="room-ref" onClick={() => onOpenFile?.(r.path)} title={`${r.path}\n\nOpens the file.`}>
            <FileCode size={12} />
            <span className="room-ref-title">{r.path.split("/").pop()}</span>
            <span className="meta">{r.path.split("/").slice(0, -1).join("/") || "file"}</span>
          </button>
        ) : r.kind === "mention" ? (
          (() => {
            const Icon = TAG_ICON[r.what];
            const body = (
              <>
                <Icon size={12} />
                <span className="room-ref-title">{r.title ?? r.label}</span>
                <span className="meta">{[r.label, r.state].filter(Boolean).join(" · ")}</span>
              </>
            );
            return r.url ? (
              <a key={`m:${r.label}`} href={r.url} className="room-ref" target={r.url.startsWith("/") ? undefined : "_blank"} rel="noreferrer" title={`${r.title ?? r.label} (${r.label})`}>
                {body}
              </a>
            ) : (
              <span key={`m:${r.label}`} className="room-ref">
                {body}
              </span>
            );
          })()
        ) : r.kind === "routed" ? (
          <span key="routed" className={`room-ref ${r.failed ? "is-failed" : ""}`} title={r.failed ? r.why : `jin routed this message${r.why ? `: ${r.why}` : ""}`}>
            <Route size={12} />
            <span className="room-ref-title">{r.failed ? "not routed" : r.agents.length ? `→ ${r.agents.map((h) => `@${h}`).join(", ")}` : "→ nobody"}</span>
            {(r.why || r.failed) && <span className="meta">{r.failed ? "@-mention an agent" : r.why}</span>}
          </span>
        ) : r.kind === "invoke" ? (
          <span key="invoke" className="room-ref" title={{ pending: "It asks for their turn on this message: approve it above the composer", approved: "You let them take a turn on this message", declined: "You declined: they did not run" }[r.state]}>
            <AtSign size={12} />
            <span className="room-ref-title">{r.agents.map((h) => `@${h}`).join(", ")}</span>
            <span className="meta">{{ pending: "waits on you", approved: "approved", declined: "declined" }[r.state]}</span>
          </span>
        ) : r.kind === "ran" ? (
          (() => {
            const failed = r.commands.filter((c) => !c.ok).length;
            return (
              <span key="ran" className="room-ref" title={`Checks this turn ran:\n${r.commands.map((c) => `${c.ok ? "passed" : "failed"}  ${c.command}`).join("\n")}`}>
                <ListChecks size={12} />
                <span className="room-ref-title">
                  ran {r.commands.length} check{r.commands.length === 1 ? "" : "s"}
                </span>
                <span className="meta">{failed ? `${failed} failed` : "passed"}</span>
              </span>
            );
          })()
        ) : r.kind === "files" ? (
          <button key={`files:${r.repo}`} type="button" className="room-ref" onClick={onOpenChanges} title={`Changed in this turn:\n${r.files.join("\n")}${r.count > r.files.length ? `\n… and ${r.count - r.files.length} more` : ""}\n\nOpens the task's changes.`}>
            <GitCompare size={12} />
            <span className="room-ref-title">{r.repo}</span>
            <span className="meta">
              {r.count} file{r.count === 1 ? "" : "s"} changed
            </span>
          </button>
        ) : (
        <a
          key={r.id}
          href={`/docs/${r.id}`}
          className="room-ref"
          title={`${r.title || "Untitled"}: ${r.did.join(", ")}`}
          onClick={(e) => {
            if (!onOpenDoc || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            onOpenDoc(r.id);
          }}
        >
          <FileText size={12} />
          <span className="room-ref-title">{r.title || "Untitled"}</span>
          <span className="meta">{r.did.join(", ")}</span>
        </a>
        ),
      )}
    </span>
  );
}

/** What you wrote: the agents you named marked, and what you tagged (a doc by its title). */
function YourText({ text, agents, refs }: { text: string; agents: RoomAgent[]; refs?: RoomMessage["refs"] }) {
  const parts = text.split(/(@[^\s),;!?]+?(?=[),.;:!?]*(?:\s|$)))/g);
  return (
    <p className="room-you-text">
      {parts.map((p, i) => {
        if (!p.startsWith("@")) return p;
        const h = p.slice(1).toLowerCase();
        const a = agents.find((x) => x.handle === h);
        if (a || h === "all")
          return (
            <span key={i} className="room-handle" data-color={a?.color}>
              {p}
            </span>
          );
        if (h.startsWith("doc:")) {
          const doc = refs?.find((r) => r.kind === "doc" && r.id === p.slice(5));
          return (
            <span key={i} className="room-tag" title={p}>
              <FileText size={11} />
              {doc && doc.kind === "doc" ? doc.title || "Untitled" : p.slice(5)}
            </span>
          );
        }
        if (h.startsWith("file:"))
          return (
            <span key={i} className="room-tag mono" title={p.slice(6)}>
              <FileCode size={11} />
              {p.slice(6)}
            </span>
          );
        if (refs?.some((r) => r.kind === "mention" && r.label.toLowerCase() === h))
          return (
            <span key={i} className="room-tag">
              {p.slice(1)}
            </span>
          );
        return p;
      })}
    </p>
  );
}

/** A room agent's pending decision: the shared compact row, its title naming the agent. */
function RoomApprovalRow({ approval, agent, onDecide }: { approval: RoomApproval; agent?: RoomAgent; onDecide: (d: "approve" | "reject") => Promise<void> }) {
  const [busyNow, setBusy] = useState(false);
  const decide = (d: "approve" | "reject") => {
    setBusy(true);
    void onDecide(d).finally(() => setBusy(false));
  };
  return (
    <ApprovalRow
      tool={approval.action.tool}
      title={`${agent ? `${agent.name}: ` : ""}${approvalTitle(approval)}`}
      command={approvalCommand(approval)}
      actions={
        <div className="approval-actions">
          <button type="button" className="button quiet" disabled={busyNow} onClick={() => decide("reject")}>
            Decline
          </button>
          <button type="button" className="button primary" disabled={busyNow} onClick={() => decide("approve")}>
            Approve
          </button>
        </div>
      }
    />
  );
}

/** An agent asks for other agents' turns on its message (opened: the message). */
function RoomRequestRow({ request, elsewhere, onDecide }: { request: RoomRequest; /** The thread it is in, when not the one shown. */ elsewhere: string | null; onDecide: (d: "approve" | "reject") => Promise<void> }) {
  const [busyNow, setBusy] = useState(false);
  const decide = (d: "approve" | "reject") => {
    setBusy(true);
    void onDecide(d).finally(() => setBusy(false));
  };
  return (
    <ApprovalRow
      tool="Agent"
      title={`${request.authorName} wants ${request.agents.map((h) => `@${h}`).join(", ")} to take a turn${elsewhere ? ` in ${elsewhere}` : ""}`}
      command={request.text}
      what="message"
      actions={
        <div className="approval-actions">
          <button type="button" className="button quiet" disabled={busyNow} onClick={() => decide("reject")}>
            Decline
          </button>
          <button type="button" className="button primary" disabled={busyNow} onClick={() => decide("approve")}>
            Approve
          </button>
        </div>
      }
    />
  );
}

/**
 * An agent's questions, mid-turn: pick an option (several where it allows), or write your own
 * answer; it goes on once you send. A steer note answers too.
 */
function RoomQuestionCard({ question, agent, onAnswer }: { question: RoomQuestion; agent?: RoomAgent; onAnswer: (answers: Record<string, string>) => Promise<void> }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const answerOf = (q: RoomQuestion["questions"][number]) => other[q.question]?.trim() || (picked[q.question] ?? []).join(", ");
  const ready = question.questions.every((q) => answerOf(q));
  const toggle = (q: RoomQuestion["questions"][number], label: string) =>
    setPicked((p) => {
      const now = p[q.question] ?? [];
      return { ...p, [q.question]: q.multiSelect ? (now.includes(label) ? now.filter((x) => x !== label) : [...now, label]) : now[0] === label ? [] : [label] };
    });
  const send = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await onAnswer(Object.fromEntries(question.questions.map((q) => [q.question, answerOf(q)])));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="room-question">
      <header className="room-question-head">
        {agent && <AgentGlob id={agent.id} color={agent.color} size={16} />}
        <strong>{agent ? `@${agent.handle}` : "An agent"}</strong>
        <span className="meta">asks you · it waits on your answer</span>
      </header>
      {question.questions.map((q) => (
        <fieldset key={q.question} className="room-question-q" disabled={busy}>
          <legend>
            {q.header && <span className="meta">{q.header} · </span>}
            {q.question}
          </legend>
          <div className="room-question-options">
            {q.options.map((o) => {
              const on = (picked[q.question] ?? []).includes(o.label) && !other[q.question]?.trim();
              return (
                <button key={o.label} type="button" className={`room-question-option ${on ? "is-on" : ""}`} aria-pressed={on} title={o.description} onClick={() => toggle(q, o.label)}>
                  <span>{o.label}</span>
                  {o.description && <span className="meta">{o.description}</span>}
                </button>
              );
            })}
          </div>
          <input className="room-steer-input" value={other[q.question] ?? ""} onChange={(e) => setOther((x) => ({ ...x, [q.question]: e.target.value }))} placeholder="Or answer in your own words" aria-label={`Your own answer to: ${q.question}`} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void send())} />
        </fieldset>
      ))}
      <div className="room-question-actions">
        <button type="button" className="button primary small" disabled={!ready || busy} onClick={() => void send()}>
          Answer
        </button>
      </div>
    </article>
  );
}

/** The room's composer: @ offers the agents; under it, who will take a turn and how. */
type Pick = { key: string; insert: string; kind: "agent" | RoomTag["kind"]; label: string; hint: string | null; id?: string | null; color?: string };

function Composer({ taskId, agents, members = [], threadTitle = "General", routing = null, onToggleRouting, onSend, ref }: { taskId: string; agents: RoomAgent[]; members?: RoomMember[]; threadTitle?: string; /** The room routes a message that names nobody (null: jin has no router). */ routing?: boolean | null; onToggleRouting?: () => void; /** route: false says it without routing it. */ onSend: (text: string, route: boolean) => Promise<boolean>; ref: React.Ref<{ insert: (handle: string) => void }> }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [pick, setPick] = useState<{ start: number; q: string; at: number } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // Where the caret goes once the new draft is in the field (-1: its end).
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = input.current;
    if (caret.current === null || !el) return;
    const at = caret.current < 0 ? el.value.length : caret.current;
    caret.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  }, [draft]);

  const draftNow = useRef(draft);
  draftNow.current = draft;
  const insert = useCallback((handle: string) => {
    const d = draftNow.current;
    setPick(null);
    input.current?.focus();
    // Already named: nothing to add.
    if (new RegExp(`(^|\\s)@${handle}\\b`, "i").test(d)) return;
    caret.current = -1;
    setDraft(`${d}${d && !/\s$/.test(d) ? " " : ""}@${handle} `);
  }, []);
  useImperativeHandle(ref, () => ({ insert }), [insert]);

  // Besides the agents: the task's PRs, issues and tasks, docs and files, as the daemon finds them for what is typed.
  const [tags, setTags] = useState<{ q: string; list: RoomTag[] }>({ q: "", list: [] });
  const q = pick?.q ?? null;
  useEffect(() => {
    if (q === null) return;
    let live = true;
    const t = setTimeout(() => void roomTagOptions(taskId, q).then((list) => live && setTags({ q, list })).catch(() => {}), 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, taskId]);

  const options = useMemo((): Pick[] => {
    if (!pick) return [];
    const who: Pick[] = [
      ...agents.map((a) => ({ key: `a:${a.id}`, insert: a.handle, kind: "agent" as const, id: a.id as string | null, label: a.name, hint: `${a.access === "writer" ? "writes code" : "read-only"} · runs`, color: a.color as string | undefined })),
      ...members.map((m) => ({ key: `t:${m.terminalId}`, insert: m.handle, kind: "agent" as const, id: null, label: m.name, hint: `${m.agent ?? "tab"} · reads when asked` })),
      { key: "a:all", insert: "all", kind: "agent", id: null, label: "Everyone", hint: "every agent" },
    ];
    const agentsNow = who.filter((o) => o.insert.startsWith(pick.q.toLowerCase()));
    const tagsNow = tags.q === pick.q ? tags.list.map((t): Pick => ({ key: `${t.kind}:${t.insert}`, insert: t.insert, kind: t.kind, label: t.label, hint: t.hint })) : [];
    return [...agentsNow, ...tagsNow].slice(0, 14);
  }, [pick, agents, members, tags]);

  const update = (value: string, caret: number) => {
    setDraft(value);
    const m = /(^|\s)@([\w./#:-]*)$/.exec(value.slice(0, caret));
    setPick(m ? { start: caret - m[2]!.length - 1, q: m[2]!, at: 0 } : null);
  };
  const choose = (handle: string) => {
    if (!pick) return;
    const el = input.current;
    const from = el?.selectionStart ?? draft.length;
    caret.current = pick.start + handle.length + 2;
    setDraft(`${draft.slice(0, pick.start)}@${handle} ${draft.slice(from)}`);
    setPick(null);
  };
  const send = async (route = true) => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    const ok = await onSend(text, route);
    setSending(false);
    if (ok) setDraft("");
  };

  const going = named(draft, agents);
  const marked = members.filter((m) => new RegExp(`(^|[^\\w@/.])@${m.handle}\\b`, "i").test(draft));
  const inOrder = going.some((a) => a.access === "writer") && going.length > 1;
  const tabsNote = marked.length ? ` · marked for ${marked.map((m) => `@${m.handle}`).join(", ")} (reads when you ask it)` : "";
  const plan = !draft.trim()
    ? `In #${threadTitle}: @ an agent to give it a turn, @ a tab to mark it · @ a PR, issue, doc or file to hand it over`
    : !going.length
      ? routing && !marked.length
        ? `jin picks who answers (maybe nobody) · ⌥↵ to only say it in #${threadTitle}`
        : `No agent runs: it is said in #${threadTitle}${tabsNote}`
      : going.length === 1
        ? `${going[0]!.name} takes a turn${busy(going[0]!) ? " (after the one it is on)" : ""}${tabsNote}`
        : inOrder
          ? `In order: ${going.map((a) => a.name).join(" → ")}${tabsNote}`
          : `At the same time: ${going.map((a) => a.name).join(", ")}${tabsNote}`;

  return (
    <form
      className="composer room-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {pick && options.length > 0 && (
        <ul className="room-pick" role="listbox" aria-label="Agents and what to tag">
          {options.map((o, i) => {
            const Icon = o.kind === "agent" ? null : TAG_ICON[o.kind];
            return (
              <li key={o.key} role="option" aria-selected={i === pick.at}>
                <button type="button" className={i === pick.at ? "is-active" : ""} onMouseDown={(e) => (e.preventDefault(), choose(o.insert))} data-color={o.color}>
                  {Icon ? <Icon size={14} className="room-pick-icon" /> : o.id ? <AgentGlob id={o.id} color={o.color} size={16} /> : <span className="room-dot" aria-hidden="true" />}
                  <span className={o.kind === "agent" ? undefined : "room-pick-label"}>{o.kind === "agent" ? `@${o.insert}` : o.label}</span>
                  <span className="meta">{o.kind === "agent" ? `${o.label} · ${o.hint}` : o.hint}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <textarea
        ref={input}
        value={draft}
        rows={1}
        aria-label="Message the room"
        placeholder={`Message #${threadTitle}… @ an agent or a tab; @ a PR, doc or file to tag it`}
        onChange={(e) => update(e.target.value, e.target.selectionStart ?? e.target.value.length)}
        onBlur={() => setTimeout(() => setPick(null), 120)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (pick && options.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              return setPick({ ...pick, at: (pick.at + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length });
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              return choose(options[Math.min(pick.at, options.length - 1)]!.insert);
            }
            if (e.key === "Escape") return setPick(null);
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            // Option/Alt+Enter: said in the thread, not routed.
            void send(!e.altKey);
          }
        }}
      />
      <div className="composer-bottom">
        <span className="composer-engine">{plan}</span>
        {routing !== null && (
          <button
            type="button"
            className={`room-route-toggle ${routing ? "is-on" : ""}`}
            aria-label="Auto-route"
            aria-pressed={routing}
            onClick={onToggleRouting}
            title={routing ? "Auto-route is on: a message that names nobody goes to the agents a small model picks (⌥↵ only says it). Click to turn it off." : "Auto-route is off: a message that names nobody is only said in the thread. Click to have a small model pick who answers."}
          >
            {routing ? <Route size={16} /> : <RouteOff size={16} />}
          </button>
        )}
        <button type="submit" className="send-button" aria-label="Send" disabled={!draft.trim() || sending}>
          <ArrowUp size={16} />
        </button>
      </div>
    </form>
  );
}

const NO_TURN: Turn = { user: null, steps: [], answer: null, error: null, startedAt: null, endedAt: null, folded: null };

/**
 * A working agent in the room as a chat shows its live turn: its name, then "Working for 12s" with
 * the steps as they happen (folded when done) and what it is writing. Only its final message goes
 * to the room; Watch opens its whole session beside the room.
 */
function LiveTurn({ taskId, agent, onWatch, onStop }: { taskId: string; agent: RoomAgent; onWatch: () => void; onStop: () => void }) {
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [steering, setSteering] = useState(false);
  const queued = agent.state === "queued";
  useEffect(() => {
    if (queued) return;
    let live = true;
    const load = async () => {
      const evs = await roomAgentEvents(taskId, agent.id, 0, true);
      if (live) setEvents(evs);
    };
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 1500);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [taskId, agent.id, agent.sessionId, queued]);
  // The turn under way, without what it was handed (the room, generated) and before its answer.
  const turn = useMemo(() => {
    const t = toTurns(toItems(events)).at(-1);
    return t && !t.endedAt ? { ...t, user: null, answer: null } : NO_TURN;
  }, [events]);
  return (
    <article className="room-msg room-live" data-color={agent.color} aria-live="polite">
      <header className="room-msg-head">
        <AgentGlob id={agent.id} color={agent.color} size={22} state={globState(fromRoom(agent.state))} label={`${agent.name}: ${STATE(agent.state)}`} />
        <span className="room-msg-name">{agent.name}</span>
        {agent.handle && <span className="meta">@{agent.handle}</span>}
        {queued && <span className="meta">waiting its turn</span>}
        <button type="button" className="room-pin" onClick={onWatch} title="Watch: its whole session, beside the room" aria-label={`Watch ${agent.name}`}>
          <Eye size={12} />
        </button>
        {!queued && (
          <button type="button" className={`room-pin ${steering ? "is-on" : ""}`} onClick={() => setSteering((v) => !v)} aria-pressed={steering} title="Steer: a note into this turn, as you would type while it works in a terminal" aria-label={`Steer ${agent.name}`}>
            <CornerDownRight size={12} />
          </button>
        )}
        {!queued && (
          <button type="button" className="room-pin" onClick={onStop} title="Stop this turn" aria-label={`Stop ${agent.name}`}>
            <Square size={11} />
          </button>
        )}
      </header>
      {!queued && (
        <div className="room-msg-body">
          <TurnView turn={turn} live streaming={agent.draft ?? ""} waiting={agent.state === "waiting_approval"} actionLine />
          {steering && <SteerBox taskId={taskId} agent={agent} onDone={() => setSteering(false)} />}
        </div>
      )}
    </article>
  );
}

/**
 * A note for a working agent: into its running turn (it takes it at its next step, as when you type
 * while it works in a terminal), or, with "Stop and redirect", instead of the rest of the turn.
 */
function SteerBox({ taskId, agent, onDone }: { taskId: string; agent: RoomAgent; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const send = async (redirect: boolean) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await steerRoomAgent(taskId, agent.id, text.trim(), redirect);
      if ("error" in r) return setNote(r.error);
      setText("");
      if (r.how === "steered") onDone();
      else setNote(r.how === "redirected" ? "Stopped: the note starts its next turn." : "It can't take a note mid-turn: it gets this as its next turn.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="room-steer">
      <form
        className="room-steer-row"
        onSubmit={(e) => {
          e.preventDefault();
          void send(false);
        }}
      >
        <input
          ref={input}
          className="room-steer-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onDone()}
          placeholder={`Steer @${agent.handle}: it takes this at its next step`}
          aria-label={`A note for ${agent.name}'s running turn`}
          disabled={busy}
        />
        <button type="submit" className="button small" disabled={busy || !text.trim()}>
          Steer
        </button>
        <button type="button" className="button small quiet" disabled={busy || !text.trim()} onClick={() => void send(true)} title="Stop this turn; the note starts its next one">
          Stop and redirect
        </button>
      </form>
      {note && <p className="meta room-steer-note">{note}</p>}
    </div>
  );
}

/** Open a thread, or change one: its title, what it is about, and what may and may not be discussed in it. */
function ThreadForm({ taskId, thread, onDone }: { taskId: string; thread: RoomThread | null; onDone: (no: number | null) => void }) {
  const [t, setT] = useState({ title: thread?.title ?? "", description: thread?.description ?? "", rules: thread?.rules ?? "" });
  const [busyNow, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const r = thread ? await editRoomThread(taskId, thread.no, t) : await openRoomThread(taskId, t);
    setBusy(false);
    if ("error" in r) return setError(r.error);
    onDone(thread ? null : r.no);
  };
  return (
    <form
      className="room-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="room-side-head">
        <span>{thread ? `#${thread.title}` : "Open a thread"}</span>
        <button type="button" className="nav-section-action" onClick={() => onDone(null)} aria-label="Close">
          <X size={14} />
        </button>
      </div>
      <label className="field">
        <span>Title</span>
        <input value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} placeholder="Review: token refresh" autoFocus required />
      </label>
      <label className="field">
        <span>What it is about</span>
        <textarea rows={3} value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} placeholder="What the participants should do here" />
      </label>
      <label className="field">
        <span>Rules: what may and may not be discussed</span>
        <textarea rows={4} value={t.rules} onChange={(e) => setT({ ...t, rules: e.target.value })} placeholder={"In scope: the refresh flow in auth/, how to test it.\nOut of scope: renames, other modules."} />
      </label>
      <p className="meta">Every agent and tab reading this thread is handed its rules first.{thread ? " Changing them is noted in the thread." : ""}</p>
      {error && <p className="machine-error">{error}</p>}
      <div className="room-form-actions">
        <button type="button" className="button quiet small" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" className="button small primary" disabled={busyNow || !t.title.trim()}>
          {thread ? "Save" : "Open it"}
        </button>
      </div>
    </form>
  );
}

/** Close a thread: no new posts; what it concluded, when there is something to say (a task's wrap-up keeps it). */
function CloseForm({ taskId, thread, onDone }: { taskId: string; thread: RoomThread | null; onDone: () => void }) {
  const [conclusion, setConclusion] = useState("");
  const [busyNow, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!thread) return null;
  const close = async () => {
    setBusy(true);
    setError(null);
    const r = await closeRoomThread(taskId, thread.no, conclusion.trim() || null);
    setBusy(false);
    if ("error" in r) return setError(r.error);
    onDone();
  };
  return (
    <form
      className="room-form"
      onSubmit={(e) => {
        e.preventDefault();
        void close();
      }}
    >
      <div className="room-side-head">
        <span>Close #{thread.title}</span>
        <button type="button" className="nav-section-action" onClick={onDone} aria-label="Cancel">
          <X size={14} />
        </button>
      </div>
      <label className="field">
        <span>Conclusion (optional)</span>
        <textarea rows={5} value={conclusion} onChange={(e) => setConclusion(e.target.value)} placeholder="What was decided, and why" autoFocus />
      </label>
      <p className="meta">A closed thread takes no new posts and stays searchable. When the task is wrapped up or merged, jin keeps its conclusion with what the task learned.</p>
      {error && <p className="machine-error">{error}</p>}
      <div className="room-form-actions">
        <button type="button" className="button quiet small" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="button small primary" disabled={busyNow}>
          Close it
        </button>
      </div>
    </form>
  );
}

/** An agent's profile: its handle, role, whether it changes the code, and what it runs with. */
/** How the room routes a message that names nobody: on or off, the model that picks, and your own rules. */
function RoutingForm({ taskId, routes, onDone }: { taskId: string; routes: RoomRouting; onDone: () => void }) {
  const [on, setOn] = useState(Boolean(routes.routing));
  const [by, setBy] = useState({ harness: routes.routingHarness ?? ("" as const), model: routes.routingModel ?? "" });
  const [fast, setFast] = useState(routes.routingFast ?? true);
  const [rules, setRules] = useState(routes.routingRules ?? "");
  const choices = useHarnesses();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const r = await setRoomRouting(taskId, { routing: on, routingHarness: by.harness || null, routingModel: by.model || null, routingFast: fast, routingRules: rules });
    setSaving(false);
    if ("error" in r) return setError(r.error);
    onDone();
  };
  return (
    <form className="room-profile" onSubmit={save}>
      <div className="room-side-head">
        <span>Routing</span>
        <button type="button" className="nav-section-action" onClick={onDone} aria-label="Close" title="Close">
          <X size={14} />
        </button>
      </div>
      <label className="field">
        <span>When you @ nobody</span>
        <select value={on ? "on" : "off"} onChange={(e) => setOn(e.target.value === "on")}>
          <option value="on">A model picks who answers</option>
          <option value="off">Nobody runs (off)</option>
        </select>
      </label>
      <label className="field">
        <span>Model</span>
        <ModelSelect choices={choices} harness={by.harness} model={by.model} none="Haiku (default)" disabled={!on} onPick={setBy} />
      </label>
      {hasFast(choices, by.harness, by.model) && (
        <label className="field room-fast">
          <span>
            <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} disabled={!on} /> Fast mode
          </span>
          <span className="meta">{by.harness === "claude" ? "Answers sooner. Billed to your usage credits, not your plan; without credits it runs at the usual speed." : "Answers sooner, and may count for more of your Codex usage."}</span>
        </label>
      )}
      <label className="field">
        <span>Rules</span>
        <textarea value={rules} onChange={(e) => setRules(e.target.value)} rows={6} maxLength={2000} disabled={!on} placeholder={"API questions go to @engineer.\nAfter a change, @reviewer looks at it.\nNever pick @designer for bugs."} />
      </label>
      <p className="meta">Your rules win over its own judgement. An @ always wins, and ⌥↵ sends one message without routing it.</p>
      {error && <p className="field-error">{error}</p>}
      <div className="room-profile-actions">
        <button type="button" className="button quiet" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={saving}>
          Save
        </button>
      </div>
    </form>
  );
}

function ProfileForm({ taskId, agent, onDone }: { taskId: string; agent: RoomAgent | null; onDone: () => void }) {
  const [p, setP] = useState<RoomProfile>({
    handle: agent?.handle ?? "",
    name: agent?.name ?? "",
    brief: agent?.brief ?? "",
    access: agent?.access ?? "read-only",
    harness: agent?.harness ?? "",
    model: agent?.model ?? "",
    effort: agent?.effort ?? "default",
  });
  const choices = useHarnesses();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof RoomProfile>(k: K, v: RoomProfile[K]) => setP((x) => ({ ...x, [k]: v }));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const r = await saveRoomAgent(taskId, agent?.id ?? null, { ...p, name: p.name.trim() || p.handle });
    setSaving(false);
    if ("error" in r) return setError(r.error);
    onDone();
  };
  return (
    <form className="room-profile" onSubmit={save}>
      <div className="room-side-head">
        <span>{agent ? `Edit ${agent.name}` : "New agent"}</span>
        <button type="button" className="nav-section-action" onClick={onDone} aria-label="Close" title="Close">
          <X size={14} />
        </button>
      </div>
      <label className="field">
        <span>Handle</span>
        <input value={p.handle} onChange={(e) => set("handle", e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))} placeholder="security" required autoFocus={!agent} />
      </label>
      <label className="field">
        <span>Name</span>
        <input value={p.name} onChange={(e) => set("name", e.target.value)} placeholder="Security reviewer" />
      </label>
      <label className="field">
        <span>Access</span>
        <select value={p.access} onChange={(e) => set("access", e.target.value as RoomProfile["access"])}>
          <option value="read-only">Read-only: reads, runs checks, writes docs</option>
          <option value="writer">Writer: changes the code</option>
        </select>
      </label>
      <label className="field">
        <span>Role</span>
        <textarea value={p.brief} onChange={(e) => set("brief", e.target.value)} rows={9} placeholder="What this agent is for, how it works, what it must not do." required />
      </label>
      <div className="field-row">
        <label className="field">
          <span>Model</span>
          <ModelSelect choices={choices} harness={p.harness} model={p.model} none={`Default (${harnessLabel(choices.default.harness)})`} onPick={(m) => setP((x) => ({ ...x, ...m }))} />
        </label>
        <label className="field">
          <span>Effort</span>
          <select value={p.effort} onChange={(e) => set("effort", e.target.value)}>
            <option value="default">default</option>
            {choices.efforts.filter((x) => x === p.effort || effortsOf(choices, p.harness, p.model).includes(x)).map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      </div>
      {agent && <p className="meta">Changes apply from its next turn; on another coding agent it begins a new session.</p>}
      {error && <p className="field-error">{error}</p>}
      <div className="room-profile-actions">
        <button type="button" className="button quiet" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={saving || !p.handle || !p.brief.trim()}>
          {agent ? "Save" : "Add agent"}
        </button>
      </div>
    </form>
  );
}

/** What an agent did, step by step: its own session, which the other agents never see. */
function AgentActivity({ taskId, agent, onClose }: { taskId: string; agent: RoomAgent; onClose: () => void }) {
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const last = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    last.current = 0;
    setEvents([]);
    let live = true;
    const load = async () => {
      const more = await roomAgentEvents(taskId, agent.id, last.current);
      if (!live || !more.length) return;
      last.current = more.at(-1)!.seq;
      setEvents((e) => [...e, ...more]);
      requestAnimationFrame(() => end.current?.scrollIntoView({ block: "end" }));
    };
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 2000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [taskId, agent.id, agent.sessionId]);
  // The same transcript as any chat: its turns, the work folded under "Worked for …", its answers.
  // What it was handed (the room since its last turn) is folded: it is long, and generated.
  return (
    <div className="room-activity">
      <div className="room-side-head">
        <span>
          {agent.name} <span className="meta">its own steps · {STATE(agent.state)}</span>
        </span>
        <button type="button" className="nav-section-action" onClick={onClose} aria-label="Close" title="Close">
          <X size={14} />
        </button>
      </div>
      <div className="room-activity-log" data-scroll="y">
        <Transcript events={events} state={agent.state === "new" || agent.state === "queued" ? "idle" : agent.state} foldPrompts empty="Nothing yet: it has not taken a turn." />
        <div ref={end} />
      </div>
    </div>
  );
}
