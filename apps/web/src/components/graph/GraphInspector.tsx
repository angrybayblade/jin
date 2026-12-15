"use client";
import { BookMarked, CheckCircle2, Copy, Flag, GitCommitHorizontal, Lightbulb, PenLine, Shuffle, Split, TriangleAlert, Undo2, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { writeClipboard } from "@/lib/clipboard";
import type { JournalEntry, JournalView } from "@/lib/daemon";

/**
 * A task's journal as a graph, to explore: every row is a checkpoint (a decision, work done, a
 * finding, a milestone, a pivot), placed left to right in the order it was written (#n) and in
 * its concern's lane. Arrows run from what a row rests on to the row (depends_on); a dashed one
 * from a replaced row to the row that replaced it. Milestones mark the whole height.
 *
 * Pick a row to inspect it: what it rests on (up, to the reasons) and what rests on it (down,
 * what a change to it ripples to) light up, the rest dims. A row resting on a replaced one is
 * stale (red ring): it was decided on something no longer true, and wants revisiting. Only
 * directly: what rests on a stale row lights up when you pick it, and turns stale itself only if
 * that row is replaced in turn.
 *
 * A new path: from any earlier row (you here, agents with branch_from), its files kept or put
 * back as they were there. A pivot row records it, its parent that row. The rows after it on the
 * old path are left behind: kept (what they found may hold), faded, under a band; a curved arrow
 * runs from the row to the one starting the new path.
 *
 * FYI: the layout is plain arithmetic (one column per row, one lane per concern), no layout
 * library: a task's journal is tens to a few hundred rows, written in order, which is already
 * the shape to show. Revisit if a journal outgrows a screen's worth of scrolling.
 */

const KIND = {
  decision: { Icon: Split, label: "Decision" },
  done: { Icon: CheckCircle2, label: "Done" },
  found: { Icon: Lightbulb, label: "Found" },
  milestone: { Icon: Flag, label: "Milestone" },
  pivot: { Icon: Shuffle, label: "Pivot" },
  change: { Icon: PenLine, label: "Changed" },
  summary: { Icon: BookMarked, label: "Summary" },
} as const;

const LANE_H = 64;
const COL_W = 50;
/** Above the first lane: room for the milestones' names, or just for an arc over its rows. */
const TOP_NAMED = 30;
const TOP_BARE = 12;
const R = 13;
const NOT_JOURNALED = "Not journaled";

type Node = JournalEntry & { x: number; y: number; lane: number };
type Edge = { from: string; to: string; kind: "rests" | "replaces" | "back" };
/** A new path from row `seq` (why: yours, optional; restore: put the files back as they were there); resolves to an error to show, or null. */
export type OnBranch = (seq: number, why: string, restore: boolean) => Promise<string | null>;

/** A row going back to an earlier checkpoint: its parent is not the row just before it. */
const wentBack = (e: JournalEntry) => Boolean(e.seq && e.parent && e.parent !== e.seq - 1);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};

/** Everything reachable from `start` by `next`, `start` left out. */
function reach(start: string, next: (id: string) => string[]): Set<string> {
  const out = new Set<string>();
  const stack = [...next(start)];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id) || id === start) continue;
    out.add(id);
    stack.push(...next(id));
  }
  return out;
}

/** `earlier`: what earlier tasks kept that bears on this one, under the overview (nothing picked). */
export function GraphInspector({ view, title, meta, earlier, onBranch, onOpenFile }: { view: JournalView; title: ReactNode; meta?: ReactNode; earlier?: ReactNode; onBranch?: OnBranch; onOpenFile?: (path: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [showReplaced, setShowReplaced] = useState(true);
  const [showChanges, setShowChanges] = useState(false);
  /** The node under the pointer, and where it is on screen (its card opens beside it). */
  const [hover, setHover] = useState<{ id: string; box: DOMRect } | null>(null);

  const all = useMemo(() => [...view.concerns.flatMap((c) => c.entries), ...view.unjournaled], [view]);
  const byId = useMemo(() => new Map(all.map((e) => [e.id, e])), [all]);
  const restingOn = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of all) for (const d of e.dependsOn ?? []) m.set(d, [...(m.get(d) ?? []), e.id]);
    return m;
  }, [all]);
  const replacedBy = useMemo(() => new Map(all.filter((e) => e.supersedes).map((e) => [e.supersedes!, e.id])), [all]);

  const { nodes, edges, lanes, off, top, width, height } = useMemo(() => {
    const shown = all
      .filter((e) => e.kind !== "summary")
      .filter((e) => showReplaced || (e.status ?? "active") === "active")
      .filter((e) => showChanges || e.concern)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.at.localeCompare(b.at));
    const lanes = view.concerns.map((c) => c.name).filter((name) => shown.some((e) => e.concern === name));
    if (shown.some((e) => !e.concern)) lanes.push(NOT_JOURNALED);
    const top = shown.some((e) => e.kind === "milestone") ? TOP_NAMED : TOP_BARE;
    const nodes: Node[] = shown.map((e, i) => {
      const lane = lanes.indexOf(e.concern ?? NOT_JOURNALED);
      return { ...e, lane, x: i * COL_W + COL_W / 2 + 12, y: top + lane * LANE_H + LANE_H / 2 };
    });
    const here = new Set(nodes.map((n) => n.id));
    const bySeq = new Map(nodes.map((n) => [n.seq, n]));
    const edges: Edge[] = [];
    for (const n of nodes) {
      for (const d of n.dependsOn ?? []) if (here.has(d)) edges.push({ from: d, to: n.id, kind: "rests" });
      if (n.supersedes && here.has(n.supersedes)) edges.push({ from: n.supersedes, to: n.id, kind: "replaces" });
      const back = wentBack(n) ? bySeq.get(n.parent!) : undefined;
      if (back) edges.push({ from: back.id, to: n.id, kind: "back" });
    }
    // Runs of rows left behind, each under one band.
    const off: { x1: number; x2: number }[] = [];
    nodes.forEach((n, i) => {
      if (!n.off) return;
      const last = off.at(-1);
      if (last && nodes[i - 1]?.off) last.x2 = n.x + COL_W / 2;
      else off.push({ x1: n.x - COL_W / 2, x2: n.x + COL_W / 2 });
    });
    return { nodes, edges, lanes, off, top, width: nodes.length * COL_W + 72, height: top + lanes.length * LANE_H + 16 };
  }, [all, view.concerns, showReplaced, showChanges]);

  const at = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const sel = picked ? byId.get(picked) : undefined;
  // What the picked row rests on (up) and what rests on it (down), all the way.
  const up = useMemo(() => (picked ? reach(picked, (id) => byId.get(id)?.dependsOn ?? []) : new Set<string>()), [picked, byId]);
  const down = useMemo(() => (picked ? reach(picked, (id) => restingOn.get(id) ?? []) : new Set<string>()), [picked, restingOn]);
  const chain = useMemo(() => {
    if (!sel) return new Set<string>();
    const s = new Set<string>();
    for (let e: JournalEntry | undefined = sel; e?.supersedes; e = byId.get(e.supersedes)) s.add(e.supersedes);
    for (let id = replacedBy.get(sel.id); id; id = replacedBy.get(id)) s.add(id);
    return s;
  }, [sel, byId, replacedBy]);

  useEffect(() => {
    const key = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      if (ev.key === "Escape") setPicked(null);
      if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        const i = nodes.findIndex((n) => n.id === picked);
        const next = nodes[ev.key === "ArrowRight" ? (i < 0 ? 0 : Math.min(nodes.length - 1, i + 1)) : Math.max(0, i - 1)];
        if (next) (setPicked(next.id), ev.preventDefault());
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [nodes, picked]);

  const related = (id: string) => !picked || id === picked || up.has(id) || down.has(id) || chain.has(id);
  const stale = all.filter((e) => (e.status ?? "active") === "active" && e.stale?.length);
  const milestones = nodes.filter((n) => n.kind === "milestone");

  return (
    <div className="graph-page">
      <header className="pane-header">
        <div className="pane-title">
          <span className="pane-name">{title}</span>
          {meta && <span className="meta">{meta}</span>}
        </div>
        <div className="graph-tools">
          <label className="graph-toggle">
            <input type="checkbox" checked={showReplaced} onChange={(e) => setShowReplaced(e.target.checked)} /> Replaced rows
          </label>
          <label className="graph-toggle">
            <input type="checkbox" checked={showChanges} onChange={(e) => setShowChanges(e.target.checked)} /> Not journaled
          </label>
        </div>
      </header>
      <div className="graph-body">
        <div className="graph-main">
        <div className="graph-scroll" data-scroll="both" onClick={() => setPicked(null)} onScroll={() => setHover(null)}>
          {nodes.length === 0 ? (
            <p className="meta graph-empty">Nothing in this task&apos;s journal yet. Its agents record decisions, work, findings, milestones and pivots as they go, and each one shows here.</p>
          ) : (
            <div className="graph-plane" style={{ minHeight: `max(100%, ${height}px)` }}>
              <div className="graph-lanes" style={{ paddingTop: top }}>
                {lanes.map((name, i) => (
                  <div key={name} className={`graph-lane-label${i % 2 ? " is-odd" : ""}${name === NOT_JOURNALED ? " is-quiet" : ""}`} style={{ height: LANE_H, lineHeight: `${LANE_H}px` }} title={name}>
                    <span>{name}</span>
                  </div>
                ))}
              </div>
              <svg className={`graph-svg${picked ? " has-pick" : ""}`} style={{ minWidth: width }} role="img" aria-label="The task's journal as a graph">
                <defs>
                  {["rests", "up", "down", "broken", "back"].map((k) => (
                    <marker key={k} id={`gi-arrow-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                      <path d="M0,0 L8,4 L0,8 z" className={`graph-arrow is-${k}`} />
                    </marker>
                  ))}
                </defs>
                {lanes.map((name, i) => (
                  <rect key={name} className={`graph-lane${i % 2 ? " is-odd" : ""}`} x={0} y={top + i * LANE_H} width="100%" height={LANE_H} />
                ))}
                {off.map((b) => (
                  <g key={`off-${b.x1}`} className="graph-offband">
                    <rect x={b.x1} y={top} width={b.x2 - b.x1} height={height - top - 16} />
                    <text x={b.x1 + 4} y={height - 4}>
                      left behind
                    </text>
                  </g>
                ))}
                {milestones.map((m) => (
                  <g key={`m-${m.id}`} className={`graph-milestone${related(m.id) ? "" : " is-dim"}`}>
                    <line x1={m.x} x2={m.x} y1={top - 8} y2="100%" />
                    <text x={m.x + 6} y={top - 14}>
                      {m.text.length > 28 ? `${m.text.slice(0, 27)}…` : m.text}
                    </text>
                  </g>
                ))}
                {edges.map((e) => {
                  const a = at.get(e.from)!;
                  const b = at.get(e.to)!;
                  const broken = e.kind === "rests" && (a.status ?? "active") !== "active" && (b.status ?? "active") === "active";
                  const tone = picked && e.kind === "rests" ? ((up.has(e.from) || e.from === picked) && (up.has(e.to) || e.to === picked) ? "up" : (down.has(e.to) || e.to === picked) && (down.has(e.from) || e.from === picked) ? "down" : null) : null;
                  const dim = picked && !tone && !(e.kind === "replaces" && (chain.has(e.from) || chain.has(e.to) || e.from === picked || e.to === picked)) && !(e.kind === "back" && (e.from === picked || e.to === picked));
                  const marker = e.kind === "rests" ? `url(#gi-arrow-${tone ?? (broken ? "broken" : "rests")})` : e.kind === "back" ? "url(#gi-arrow-back)" : undefined;
                  return <path key={`${e.kind}:${e.from}:${e.to}`} d={e.kind === "back" ? backPath(a, b) : edgePath(a, b)} className={`graph-edge is-${e.kind}${broken ? " is-broken" : ""}${tone ? ` is-${tone}` : ""}${dim ? " is-dim" : ""}`} markerEnd={marker} />;
                })}
                {nodes.map((n) => {
                  const { Icon, label } = KIND[n.kind];
                  const status = n.status ?? "active";
                  const big = n.kind === "milestone" || n.kind === "pivot";
                  return (
                    <g
                      key={n.id}
                      className={`graph-node is-${n.kind} is-${status}${n.stale?.length ? " is-stale" : ""}${n.off ? " is-off" : ""}${n.id === picked ? " is-picked" : ""}${up.has(n.id) ? " is-up" : ""}${down.has(n.id) ? " is-down" : ""}${related(n.id) ? "" : " is-dim"}`}
                      transform={`translate(${n.x} ${n.y})`}
                      onClick={(ev) => (ev.stopPropagation(), setHover(null), setPicked(n.id === picked ? null : n.id))}
                      onPointerEnter={(ev) => ev.pointerType === "mouse" && setHover({ id: n.id, box: ev.currentTarget.getBoundingClientRect() })}
                      onPointerLeave={() => setHover(null)}
                      role="button"
                      aria-label={`#${n.seq} ${label}: ${n.text}`}
                    >
                      {n.kind === "milestone" ? <rect className="graph-shape" x={-R - 1} y={-R - 1} width={2 * R + 2} height={2 * R + 2} transform="rotate(45)" rx={4} /> : n.kind === "change" ? <circle className="graph-shape" r={R - 6} /> : <circle className="graph-shape" r={big ? R + 2 : R} />}
                      {n.kind !== "change" && <Icon x={-7} y={-7} width={14} height={14} className="graph-icon" />}
                      <text className="graph-seq" y={R + 15}>
                        #{n.seq}
                      </text>
                      {n.stale?.length ? <circle className="graph-stale-dot" cx={R - 2} cy={-R + 2} r={4} /> : null}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>
        <Legend />
        </div>
        {hover && at.has(hover.id) && <HoverCard e={at.get(hover.id)!} box={hover.box} byId={byId} restingOn={restingOn} replacedBy={replacedBy} />}
        <aside className="graph-inspector" aria-label="Inspector" data-scroll="y">
          {sel ? (
            <Inspect key={sel.id} e={sel} byId={byId} restingOn={restingOn} replacedBy={replacedBy} rippled={down.size} onPick={setPicked} onClose={() => setPicked(null)} onBranch={onBranch} onOpenFile={onOpenFile} />
          ) : (
            <Overview all={all} stale={stale} byId={byId} onPick={setPicked} earlier={earlier} />
          )}
        </aside>
      </div>
    </div>
  );
}

/** Going back: from the checkpoint to the row that went back to it, an arc under the rows between. */
function backPath(a: Node, b: Node): string {
  const span = b.x - a.x;
  const drop = Math.min(LANE_H / 2 - 2, 16 + span * 0.05);
  const ay = a.y + R * 0.8;
  const by = b.y + R * 0.9;
  return `M${a.x},${ay} C${a.x + span * 0.25},${Math.max(ay, by) + drop * 1.7} ${b.x - span * 0.25},${Math.max(ay, by) + drop * 1.7} ${b.x - 2},${by + 1}`;
}

/** An arrow from a to b: a curve across lanes; along one lane, an arc over the rows between. */
function edgePath(a: Node, b: Node): string {
  if (a.lane === b.lane) {
    const span = b.x - a.x;
    if (span <= COL_W * 1.2) return `M${a.x + R},${a.y} L${b.x - R - 2},${b.y}`;
    const lift = Math.min(LANE_H / 2 - 4, 14 + span * 0.04);
    return `M${a.x + R * 0.7},${a.y - R * 0.7} C${a.x + span * 0.3},${a.y - lift * 1.6} ${b.x - span * 0.3},${b.y - lift * 1.6} ${b.x - R * 0.7},${b.y - R * 0.75}`;
  }
  const dx = Math.max(24, (b.x - a.x) / 2);
  const ey = b.y + (a.y < b.y ? -R * 0.6 : R * 0.6);
  return `M${a.x + R},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${ey} ${b.x - R - 1},${ey}`;
}

/** The card's widest; it is only as wide as what it says. */
const CARD_W = 300;

/**
 * A node's row at a glance, while the pointer is on it: what it says and why, who wrote it, and
 * how it is tied to others by number (its lane already names its concern). Picking the node opens
 * all of it in the inspector.
 * Above the node when it is low on the screen, below otherwise; never past the window's sides.
 */
function HoverCard({ e, box, byId, restingOn, replacedBy }: { e: JournalEntry; box: DOMRect; byId: Map<string, JournalEntry>; restingOn: Map<string, string[]>; replacedBy: Map<string, string> }) {
  const { Icon, label } = KIND[e.kind];
  const status = e.status ?? "active";
  const nums = (ids: string[] | undefined) => (ids ?? []).map((id) => byId.get(id)?.seq).filter(Boolean).sort((a, b) => a! - b!).map((n) => `#${n}`).join(", ");
  const by = replacedBy.get(e.id);
  const ties: [string, string][] = (
    [
      ["Rests on", nums(e.dependsOn)],
      ["Rest on it", nums(restingOn.get(e.id))],
      ["Replaces", nums(e.supersedes ? [e.supersedes] : [])],
      ["Replaced by", nums(by ? [by] : [])],
      ["New path from", wentBack(e) ? `#${e.parent}` : ""],
      ["Revisit", e.stale?.length ? `${nums(e.stale)} ${e.stale.length === 1 ? "was" : "were"} replaced` : ""],
      ["By", e.session ?? ""],
    ] as [string, string][]
  ).filter(([, v]) => v);
  const above = box.top + box.height / 2 > window.innerHeight / 2;
  // Its middle (the card centres itself on it), kept far enough in for the widest card.
  const left = Math.max(CARD_W / 2 + 8, Math.min(box.left + box.width / 2, window.innerWidth - CARD_W / 2 - 8));
  return createPortal(
    <div className="graph-card" role="tooltip" style={{ maxWidth: CARD_W, left, ...(above ? { bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }) }}>
      <div className="gi-head">
        <span className={`gi-kind is-${e.kind}`}>
          <Icon size={13} /> {label}
        </span>
        <span className="gi-seq">#{e.seq}</span>
        {status !== "active" && <span className="gi-chip">{status === "superseded" ? "replaced" : "dropped"}</span>}
        {e.off && <span className="gi-chip is-off">left behind</span>}
        <span className="graph-card-when">{ago(e.at)}</span>
      </div>
      <div className="graph-card-body">
        <p>{e.text}</p>
        {e.why && <p className="graph-card-why">{e.why}</p>}
      </div>
      {ties.length > 0 && (
        <dl className="graph-card-ties">
          {ties.map(([k, v]) => (
            <div key={k} className={k === "Revisit" ? "is-stale" : undefined}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>,
    document.body,
  );
}

function RowLink({ e, onPick, note }: { e: JournalEntry; onPick: (id: string) => void; note?: string }) {
  const { Icon, label } = KIND[e.kind];
  const status = e.status ?? "active";
  return (
    <button type="button" className={`gi-row is-${e.kind} is-${status}${e.stale?.length ? " is-stale" : ""}${e.off ? " is-off" : ""}`} onClick={() => onPick(e.id)} title={`#${e.seq} ${label}`}>
      <Icon size={12} className="gi-row-icon" />
      <span className="gi-row-seq">#{e.seq}</span>
      <span className="gi-row-text">{e.text}</span>
      {note && <span className="gi-row-note">{note}</span>}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="gi-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Inspect({ e, byId, restingOn, replacedBy, rippled, onPick, onClose, onBranch, onOpenFile }: { e: JournalEntry; byId: Map<string, JournalEntry>; restingOn: Map<string, string[]>; replacedBy: Map<string, string>; rippled: number; onPick: (id: string) => void; onClose: () => void; onBranch?: OnBranch; onOpenFile?: (path: string) => void }) {
  const { Icon, label } = KIND[e.kind];
  const status = e.status ?? "active";
  const rows = (ids: string[] | undefined) => (ids ?? []).map((id) => byId.get(id)).filter((x): x is JournalEntry => Boolean(x));
  const deps = rows(e.dependsOn);
  const dependents = rows(restingOn.get(e.id));
  const replaces = e.supersedes ? byId.get(e.supersedes) : undefined;
  const by = replacedBy.get(e.id) ? byId.get(replacedBy.get(e.id)!) : undefined;
  const stale = rows(e.stale);
  const all = [...byId.values()];
  const backTo = wentBack(e) ? all.find((r) => r.seq === e.parent) : undefined;
  const n = e.seq ?? 0;
  const leftBy = e.off ? all.filter((r) => wentBack(r) && (r.parent ?? 0) < n && (r.seq ?? 0) > n).sort((a, b) => a.seq! - b.seq!)[0] : undefined;
  return (
    <div className="gi">
      <header className="gi-head">
        <span className={`gi-kind is-${e.kind}`}>
          <Icon size={13} /> {label}
        </span>
        <span className="gi-seq">#{e.seq}</span>
        {status !== "active" && <span className="gi-chip">{status === "superseded" ? "replaced" : "dropped"}</span>}
        {e.off && <span className="gi-chip is-off">left behind</span>}
        {e.level === "global" && <span className="gi-chip is-kept">kept long-term</span>}
        <button type="button" className="button quiet icon-only small gi-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <X size={13} />
        </button>
      </header>
      <p className="gi-text">{e.text}</p>
      {e.why && <p className="gi-why">{e.why}</p>}
      <p className="meta">
        {e.concern ?? NOT_JOURNALED} · {e.session ?? "?"} · <span title={new Date(e.at).toLocaleString()}>{ago(e.at)}</span>
      </p>
      {stale.length > 0 && (
        <div className="gi-alert">
          <TriangleAlert size={13} />
          <div>
            <strong>Revisit:</strong> it rests on {stale.length === 1 ? "a row" : "rows"} since replaced or dropped.
            {stale.map((s) => (
              <RowLink key={s.id} e={s} onPick={onPick} note={replacedBy.get(s.id) ? `replaced by #${byId.get(replacedBy.get(s.id)!)?.seq}` : "dropped"} />
            ))}
          </div>
        </div>
      )}
      {(replaces || by || backTo || leftBy) && (
        <Section title="History">
          {replaces && <RowLink e={replaces} onPick={onPick} note="it replaces" />}
          {by && <RowLink e={by} onPick={onPick} note="replaced by" />}
          {backTo && <RowLink e={backTo} onPick={onPick} note="new path from" />}
          {leftBy && <RowLink e={leftBy} onPick={onPick} note="left behind by" />}
        </Section>
      )}
      <Section title={`Rests on${deps.length ? ` · ${deps.length}` : ""}`}>{deps.length ? deps.map((d) => <RowLink key={d.id} e={d} onPick={onPick} />) : <p className="meta">Nothing named.</p>}</Section>
      <Section title={`Rest on it${dependents.length ? ` · ${dependents.length}` : ""}`}>
        {dependents.length ? dependents.map((d) => <RowLink key={d.id} e={d} onPick={onPick} />) : <p className="meta">Nothing yet.</p>}
        {rippled > dependents.length && <p className="meta">A change here ripples to {rippled} rows in all (lit on the graph).</p>}
      </Section>
      {e.refs.length > 0 && (
        <Section title="Evidence">
          <ul className="gi-refs">
            {e.refs.map((r) => (
              <li key={`${r.type}:${r.text}`}>
                <span className="gi-ref-type">{r.type}</span>{" "}
                {r.type === "file" && onOpenFile ? (
                  <button type="button" className="gi-file" title={`Open ${r.text}`} onClick={() => onOpenFile(r.text)}>
                    {r.text}
                  </button>
                ) : (
                  <span title={r.text}>{r.text}</span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Code at this point">
        {e.code && Object.keys(e.code).length ? (
          <ul className="gi-code">
            {Object.entries(e.code).map(([repo, sha]) => (
              <li key={repo}>
                <GitCommitHorizontal size={12} />
                <span className="gi-repo">{repo}</span>
                <code title={sha}>{sha.slice(0, 8)}</code>
                <button type="button" className="button quiet icon-only small" title="Copy the commit" aria-label={`Copy ${repo}'s commit`} onClick={() => void writeClipboard(sha)}>
                  <Copy size={11} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="meta">No checkpoint of the code for this row.</p>
        )}
        {onBranch && e.seq ? <NewPath e={e} onBranch={onBranch} /> : null}
      </Section>
    </div>
  );
}

/**
 * A new path from this row, with what it does spelled out first: keeping the files, or putting
 * them back as they were here (they change under the agents, so here it is yours to choose).
 */
function NewPath({ e, onBranch }: { e: JournalEntry; onBranch: OnBranch }) {
  const repos = Object.keys(e.code ?? {});
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [restore, setRestore] = useState(repos.length > 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" className="button small gi-goback-open" onClick={() => setOpen(true)}>
        <Undo2 size={13} /> New path from #{e.seq}…
      </button>
    );
  const go = async () => {
    setBusy(true);
    setError(null);
    const err = await onBranch(e.seq!, why.trim(), restore).catch((x) => String(x));
    setBusy(false);
    if (err) setError(err);
    else setOpen(false);
  };
  return (
    <div className="gi-goback">
      <p>Starts a new path from #{e.seq}: the rows after it on this path are left behind (kept and marked), and every agent reads where the task went. A choice replaced after #{e.seq} counts again.</p>
      <label className="gi-goback-choice">
        <input type="radio" name="files" checked={restore} disabled={!repos.length || busy} onChange={() => setRestore(true)} />
        <span>
          <strong>Put the files back</strong> as they were at #{e.seq}
          {repos.length ? ` (${repos.join(", ")})` : " (no code checkpoint here)"}. Commits, branches and the index stay; the difference shows as uncommitted changes. How the files are now is pinned first. Waits until no agent is mid-turn.
        </span>
      </label>
      <label className="gi-goback-choice">
        <input type="radio" name="files" checked={!restore} disabled={busy} onChange={() => setRestore(false)} />
        <span>
          <strong>Keep the files</strong> as they are: agents rework them on the new path.
        </span>
      </label>
      <textarea rows={2} value={why} placeholder="Why (optional): agents read it" onChange={(ev) => setWhy(ev.target.value)} disabled={busy} />
      {error && <p className="gi-goback-error">{error}</p>}
      <div className="gi-goback-actions">
        <button type="button" className="button small primary" onClick={() => void go()} disabled={busy}>
          <Undo2 size={13} /> {busy ? "Starting…" : `New path from #${e.seq}`}
        </button>
        <button type="button" className="button small quiet" onClick={() => (setOpen(false), setError(null))} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Overview({ all, stale, byId, onPick, earlier }: { all: JournalEntry[]; stale: JournalEntry[]; byId: Map<string, JournalEntry>; onPick: (id: string) => void; earlier?: ReactNode }) {
  const live = all.filter((e) => e.concern && (e.status ?? "active") === "active" && !e.off);
  const back = all.filter(wentBack).filter((e) => !e.off).sort((a, b) => a.seq! - b.seq!).at(-1);
  const left = all.filter((e) => e.off && e.concern).length;
  const count = (k: JournalEntry["kind"]) => live.filter((e) => e.kind === k).length;
  const milestone = live.filter((e) => e.kind === "milestone").sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).at(-1);
  const since = milestone ? live.filter((e) => (e.seq ?? 0) > (milestone.seq ?? 0)).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)) : [];
  const replaced = all.filter((e) => e.status === "superseded").length;
  // Wrapping the task up writes one: not a checkpoint, so not on the graph.
  const summary = all.filter((e) => e.kind === "summary" && (e.status ?? "active") === "active").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return (
    <div className="gi">
      <header className="gi-head">
        <span className="gi-kind">Where the work stands</span>
      </header>
      <p className="meta">
        {[plural(count("decision"), "decision"), plural(count("found"), "finding"), `${count("done")} done`, plural(count("milestone"), "milestone"), plural(count("pivot"), "pivot"), replaced ? `${replaced} replaced` : ""].filter(Boolean).join(" · ")}
      </p>
      {summary && (
        <Section title="Summary">
          <p className="gi-summary">{summary.text}</p>
        </Section>
      )}
      {back && (
        <Section title="Latest new path">
          <RowLink e={back} onPick={onPick} />
          {left > 0 && <p className="meta">{plural(left, "row")} left behind on earlier paths (faded on the graph).</p>}
        </Section>
      )}
      {milestone && (
        <Section title="Latest milestone">
          <RowLink e={milestone} onPick={onPick} />
          {since.length > 0 && <p className="meta">Since then{since.length > 6 ? ` (latest 6 of ${since.length})` : ""}:</p>}
          {since.slice(-6).map((e) => (
            <RowLink key={e.id} e={e} onPick={onPick} />
          ))}
        </Section>
      )}
      <Section title={`To revisit${stale.length ? ` · ${stale.length}` : ""}`}>
        {stale.length ? (
          stale.map((e) => <RowLink key={e.id} e={e} onPick={onPick} note={`on ${e.stale!.map((id) => `#${byId.get(id)?.seq}`).join(", ")}`} />)
        ) : (
          <p className="meta">Nothing rests on a replaced row.</p>
        )}
      </Section>
      {earlier}
      <Section title="Exploring it">
        <p className="meta">Pick a row: what it rests on lights up in ink, what rests on it (where a change ripples) in copper. ← → step through the rows, Esc clears. Any row can start a new path, its files kept or put back. The legend under the graph says what each mark means.</p>
      </Section>
    </div>
  );
}

/** One mark of the legend: a node drawn as the graph draws it (same classes, so the same look). */
function NodeKey({ kind, status = "active", stale = false, off = false }: { kind: keyof typeof KIND; status?: "active" | "superseded"; stale?: boolean; off?: boolean }) {
  const { Icon } = KIND[kind];
  const r = 9;
  return (
    <svg width={26} height={26} viewBox="-13 -13 26 26" aria-hidden className="graph-key-svg">
      <g className={`graph-node is-${kind} is-${status}${stale ? " is-stale" : ""}${off ? " is-off" : ""}`}>
        {kind === "milestone" ? <rect className="graph-shape" x={-r + 1} y={-r + 1} width={2 * r - 2} height={2 * r - 2} transform="rotate(45)" rx={3} /> : kind === "change" ? <circle className="graph-shape" r={r - 4} /> : <circle className="graph-shape" r={kind === "pivot" ? r + 1 : r} />}
        {kind !== "change" && <Icon x={-5.5} y={-5.5} width={11} height={11} className="graph-icon" />}
        {stale && <circle className="graph-stale-dot" cx={r - 2} cy={-r + 2} r={3} />}
      </g>
    </svg>
  );
}

/** A line as the graph draws its edges. */
function EdgeKey({ kind }: { kind: "rests" | "replaces" | "broken" | "up" | "down" | "back" }) {
  const cls = kind === "rests" || kind === "replaces" || kind === "back" ? `graph-edge is-${kind}` : kind === "broken" ? "graph-edge is-rests is-broken" : `graph-edge is-rests is-${kind}`;
  return (
    <svg width={34} height={12} aria-hidden className="graph-key-svg">
      <path d="M2,6 L26,6" className={cls} markerEnd={kind === "replaces" ? undefined : `url(#gi-key-arrow-${kind})`} />
    </svg>
  );
}

/** What every mark on the graph means: kinds, states and lines, drawn as the graph draws them. */
function Legend() {
  const items: { key: ReactNode; label: string; hint: string }[] = [
    { key: <NodeKey kind="decision" />, label: "Decision", hint: "a choice made, with why" },
    { key: <NodeKey kind="found" />, label: "Finding", hint: "something learned that shapes the work" },
    { key: <NodeKey kind="done" />, label: "Done", hint: "a piece of work finished" },
    { key: <NodeKey kind="milestone" />, label: "Milestone", hint: "a point the work reached (a line marks it)" },
    { key: <NodeKey kind="pivot" />, label: "Pivot", hint: "a change of direction, with why" },
    { key: <NodeKey kind="change" />, label: "Not journaled", hint: "changes made in a turn with no entry" },
    { key: <NodeKey kind="decision" status="superseded" />, label: "Replaced", hint: "a later row replaced it" },
    { key: <NodeKey kind="done" stale />, label: "To revisit", hint: "rests on a row since replaced" },
    { key: <NodeKey kind="done" off />, label: "Left behind", hint: "on a path the task left for a new one" },
  ];
  const lines: { key: ReactNode; label: string; hint: string }[] = [
    { key: <EdgeKey kind="rests" />, label: "Rests on", hint: "from the reason to what follows from it" },
    { key: <EdgeKey kind="replaces" />, label: "Replaced by", hint: "from the old row to the one replacing it" },
    { key: <EdgeKey kind="broken" />, label: "Broken", hint: "a replaced row something still rests on" },
    { key: <EdgeKey kind="up" />, label: "Its reasons", hint: "what the picked row rests on, all the way up" },
    { key: <EdgeKey kind="down" />, label: "Its ripple", hint: "what rests on the picked row, all the way down" },
    { key: <EdgeKey kind="back" />, label: "New path", hint: "from a row to the one starting a path from it" },
  ];
  return (
    <footer className="graph-legend" aria-label="Legend" data-scroll="y">
      <svg width={0} height={0} aria-hidden style={{ position: "absolute" }}>
        <defs>
          {(["rests", "up", "down", "broken", "back"] as const).map((k) => (
            <marker key={k} id={`gi-key-arrow-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" className={`graph-arrow is-${k}`} />
            </marker>
          ))}
        </defs>
      </svg>
      {(
        [
          ["Rows", items],
          ["Lines", lines],
        ] as const
      ).map(([name, list]) => (
        <section key={name} className="graph-legend-group">
          <h3>{name}</h3>
          <ul>
            {list.map((i) => (
              <li key={i.label}>
                <span className="graph-legend-key">{i.key}</span>
                <span className="graph-legend-label">{i.label}</span>
                <span className="graph-legend-hint">{i.hint}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </footer>
  );
}
