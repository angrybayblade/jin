/**
 * Drag a divider between two panes: follows the pointer, kept `minA` px from the start and
 * `minB` px from the end, and reports the split as a percent of `size` (two decimals). Shared
 * by a page's two panes (components/Panes.tsx) and a task's panes (workspace/PaneArea.tsx).
 */
export function dragDivider(
  e: React.PointerEvent,
  o: { axis: "x" | "y"; start: number; size: number; minA: number; minB: number; onMove: (pct: number) => void; onEnd: (pct: number) => void },
) {
  e.preventDefault();
  (e.target as HTMLElement).setPointerCapture(e.pointerId);
  const pct = (ev: PointerEvent) => {
    const pos = (o.axis === "x" ? ev.clientX : ev.clientY) - o.start;
    const clamped = Math.min(Math.max(pos, o.minA), Math.max(o.minA, o.size - o.minB));
    return Number(((clamped / o.size) * 100).toFixed(2));
  };
  const move = (ev: PointerEvent) => o.onMove(pct(ev));
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    o.onEnd(pct(ev));
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
