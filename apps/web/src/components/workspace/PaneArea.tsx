// Imported by TaskWorkspace (a client component), so it runs in the browser too.
import { useRef, useState, type ReactNode } from "react";
import { dragDivider } from "@/lib/drag-divider";
import { rects, resize, type Edge, type PaneLayout, type Path } from "@/lib/pane-layout";

/** Where a dragged tab lands on a pane: one of its edges (split there) or its middle (move there). */
export type Zone = Edge | "center";

/** The smallest a pane gets while a divider is dragged, in px: room for a usable terminal. */
const MIN_W = 220;
const MIN_H = 120;
/** How close to an edge (as a share of the pane) a drop splits instead of moving. */
const EDGE = 0.25;

/** The MIME type a dragged tab carries (its key), so other drags (files, text) are ignored. */
export const TAB_MIME = "application/x-jin-tab";

/**
 * A task's panes. Each pane is drawn at its place in the layout as a sibling of the others (not
 * nested in its splits), so splitting a pane, or dragging a divider, never remounts what another
 * pane shows: its terminal stays connected and its editor keeps its state.
 *
 * While a tab is dragged (`dragging`), each pane is covered by a drop target: near an edge it
 * splits the pane there, in the middle it moves the tab into the pane.
 */
export function PaneArea({
  layout,
  dragging,
  renderPane,
  onFocus,
  onResize,
  onDrop,
}: {
  layout: PaneLayout;
  /** The key of the tab being dragged, if any. */
  dragging: string | null;
  renderPane: (pane: string, focused: boolean) => ReactNode;
  onFocus: (pane: string) => void;
  onResize: (path: Path, pct: number) => void;
  onDrop: (tab: string, pane: string, zone: Zone) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // A divider being dragged: drawn from this until it is let go, then saved once.
  const [live, setLive] = useState<{ path: Path; at: number } | null>(null);
  const [hover, setHover] = useState<{ pane: string; zone: Zone } | null>(null);
  const shown = live ? resize(layout, live.path, live.at) : layout;
  const { panes, dividers } = rects(shown.root);
  const split = panes.length > 1;

  const startDrag = (e: React.PointerEvent, d: (typeof dividers)[number]) => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const row = d.dir === "row";
    dragDivider(e, {
      axis: row ? "x" : "y",
      start: row ? r.left + (r.width * d.x) / 100 : r.top + (r.height * d.y) / 100,
      size: row ? (r.width * d.w) / 100 : (r.height * d.h) / 100,
      minA: row ? MIN_W : MIN_H,
      minB: row ? MIN_W : MIN_H,
      onMove: (at) => setLive({ path: d.path, at }),
      onEnd: (at) => {
        setLive(null);
        onResize(d.path, at);
      },
    });
  };

  const zoneAt = (e: React.DragEvent): Zone => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const near: [Edge, number][] = [
      ["left", x],
      ["right", 1 - x],
      ["top", y],
      ["bottom", 1 - y],
    ];
    const [edge, d] = near.reduce((a, b) => (b[1] < a[1] ? b : a));
    return d < EDGE ? edge : "center";
  };

  return (
    <div ref={box} className={`pane-area${live ? " is-resizing" : ""}${split ? " is-split" : ""}`}>
      {panes.map((p) => (
        <div
          key={p.id}
          className={`tpane${split && shown.focus === p.id ? " is-focused" : ""}`}
          style={{ left: `${p.x}%`, top: `${p.y}%`, width: `${p.w}%`, height: `${p.h}%` }}
          onPointerDownCapture={() => onFocus(p.id)}
          onFocusCapture={() => onFocus(p.id)}
        >
          {renderPane(p.id, shown.focus === p.id)}
          {dragging && (
            <div
              className="tpane-drop"
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(TAB_MIME)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const zone = zoneAt(e);
                if (hover?.pane !== p.id || hover.zone !== zone) setHover({ pane: p.id, zone });
              }}
              onDragLeave={() => setHover((h) => (h?.pane === p.id ? null : h))}
              onDrop={(e) => {
                e.preventDefault();
                const tab = e.dataTransfer.getData(TAB_MIME) || dragging;
                setHover(null);
                if (tab) onDrop(tab, p.id, zoneAt(e));
              }}
            >
              {hover?.pane === p.id && <div className={`tpane-drop-hint is-${hover.zone}`} />}
            </div>
          )}
        </div>
      ))}
      {dividers.map((d) => {
        const row = d.dir === "row";
        const style = row
          ? { left: `${d.x + (d.w * d.at) / 100}%`, top: `${d.y}%`, height: `${d.h}%` }
          : { top: `${d.y + (d.h * d.at) / 100}%`, left: `${d.x}%`, width: `${d.w}%` };
        return (
          <div
            key={`div:${d.path}`}
            className={`tpane-divider is-${d.dir}`}
            style={style}
            role="separator"
            aria-orientation={row ? "vertical" : "horizontal"}
            aria-label="Resize panes"
            title="Drag to resize; double-click to make them even"
            onPointerDown={(e) => startDrag(e, d)}
            onDoubleClick={() => onResize(d.path, 50)}
          >
            <span className="tpane-divider-line" />
          </div>
        );
      })}
    </div>
  );
}
