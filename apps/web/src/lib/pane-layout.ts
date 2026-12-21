/**
 * A task's panes: how its tabs are split into side-by-side (or stacked) views. Pure data and
 * functions, no React or DOM, so every step is unit tested (apps/web/test/pane-layout.test.ts).
 *
 *   root ── a tree of splits; each split has two children and one divider ("at", % of its size)
 *   where ── tab → the pane it is in (a tab is in exactly one pane: a terminal has one size)
 *   active ── pane → the tab it shows
 *   focus ── the pane new tabs open in, and that ⌘W, ⌘1–9 and ⌘\ act on
 *
 * The open tabs themselves are not kept here: the workspace knows them (terminals, files, docs,
 * the room, the graph, the changes). `reconcile` fits the layout to them, so a layout read back
 * from storage, or one that a closed tab left behind, is always valid.
 *
 * Decisions (FYI):
 * - Binary splits only. Three columns are two nested splits; one divider per split keeps
 *   resizing simple.
 * - Tabs keep one order (the workspace's); a pane shows its own tabs in that order. No
 *   per-pane reordering.
 * - A pane with no tabs closes, and its sibling takes its place. The last pane stays.
 */

export type Dir = "row" | "col"; // row: side by side; col: one above the other
export type Edge = "left" | "right" | "top" | "bottom";
export type Node = { pane: string } | { dir: Dir; at: number; a: Node; b: Node };

export interface PaneLayout {
  root: Node;
  where: Record<string, string>;
  active: Record<string, string>;
  focus: string;
}

/** A split's place in the tree: the a/b choices from the root ("" is the root). */
export type Path = string;

const MIN_AT = 5;
const MAX_AT = 95;

export const single = (): PaneLayout => ({ root: { pane: "p1" }, where: {}, active: {}, focus: "p1" });

const isLeaf = (n: Node): n is { pane: string } => "pane" in n;

/** Every pane's id, left to right, top to bottom. */
export function panesOf(n: Node): string[] {
  return isLeaf(n) ? [n.pane] : [...panesOf(n.a), ...panesOf(n.b)];
}

/** The tabs in a pane, in the workspace's order. */
export const tabsIn = (l: PaneLayout, pane: string, order: string[]): string[] => order.filter((k) => l.where[k] === pane);

/** The tab a pane shows: its active one while it is there, else its first. */
export function shownIn(l: PaneLayout, pane: string, order: string[]): string | null {
  const tabs = tabsIn(l, pane, order);
  const a = l.active[pane];
  return a && tabs.includes(a) ? a : (tabs[0] ?? null);
}

function newPaneId(l: PaneLayout): string {
  const n = Math.max(0, ...panesOf(l.root).map((p) => Number(p.slice(1)) || 0));
  return `p${n + 1}`;
}

/** Replace the leaf `pane` with `by`. */
function replaceLeaf(n: Node, pane: string, by: Node): Node {
  if (isLeaf(n)) return n.pane === pane ? by : n;
  return { ...n, a: replaceLeaf(n.a, pane, by), b: replaceLeaf(n.b, pane, by) };
}

/** Remove the leaf `pane`: its sibling takes the parent split's place. */
function removeLeaf(n: Node, pane: string): Node {
  if (isLeaf(n)) return n;
  if (isLeaf(n.a) && n.a.pane === pane) return n.b;
  if (isLeaf(n.b) && n.b.pane === pane) return n.a;
  return { ...n, a: removeLeaf(n.a, pane), b: removeLeaf(n.b, pane) };
}

/**
 * Fit the layout to the open tabs (in the workspace's order): forget closed tabs and panes that
 * are gone, put new tabs in the focused pane, close panes left with no tabs (but never the last
 * one), and keep each pane's active tab and the focus valid. Returns `l` itself when nothing changes.
 */
export function reconcile(l: PaneLayout, open: string[]): PaneLayout {
  let panes = panesOf(l.root);
  const focus = panes.includes(l.focus) ? l.focus : panes[0]!;
  const where: Record<string, string> = {};
  for (const k of open) where[k] = l.where[k] && panes.includes(l.where[k]!) ? l.where[k]! : focus;
  let root = l.root;
  for (const p of panes) {
    if (panesOf(root).length > 1 && !open.some((k) => where[k] === p)) root = removeLeaf(root, p);
  }
  panes = panesOf(root);
  const active: Record<string, string> = {};
  for (const p of panes) {
    const a = l.active[p];
    if (a && where[a] === p) active[p] = a;
  }
  const next: PaneLayout = { root, where, active, focus: panes.includes(focus) ? focus : panes[0]! };
  return same(l, next) ? l : next;
}

function same(a: PaneLayout, b: PaneLayout): boolean {
  return a.focus === b.focus && a.root === b.root && sameRecord(a.where, b.where) && sameRecord(a.active, b.active);
}
function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** Show a tab: in its pane, or (a new one) in the focused pane; its pane takes the focus. */
export function activate(l: PaneLayout, k: string): PaneLayout {
  const pane = l.where[k] ?? l.focus;
  return { ...l, where: { ...l.where, [k]: pane }, active: { ...l.active, [pane]: k }, focus: pane };
}

export function focusPane(l: PaneLayout, pane: string): PaneLayout {
  return l.focus === pane || !panesOf(l.root).includes(pane) ? l : { ...l, focus: pane };
}

/** Before a tab closes: if its pane shows it, show its neighbour in that pane instead. */
export function leave(l: PaneLayout, k: string, order: string[]): PaneLayout {
  const pane = l.where[k];
  if (!pane || shownIn(l, pane, order) !== k) return l;
  const tabs = tabsIn(l, pane, order);
  const i = tabs.indexOf(k);
  const next = tabs[i + 1] ?? tabs[i - 1];
  const active = { ...l.active };
  if (next) active[pane] = next;
  else delete active[pane];
  return { ...l, active };
}

/** Move a tab to another pane, shown and focused there. The pane it leaves closes if it is now empty. */
export function move(l: PaneLayout, k: string, pane: string, order: string[]): PaneLayout {
  const from = l.where[k];
  if (!from || from === pane || !panesOf(l.root).includes(pane)) return from === pane ? activate(l, k) : l;
  const left = leave(l, k, order);
  return reconcile({ ...left, where: { ...left.where, [k]: pane }, active: { ...left.active, [pane]: k }, focus: pane }, order);
}

/**
 * Split `pane` at `edge` and move the tab into the new half. Nothing happens when the tab is
 * the only one in that pane (the other half would be empty).
 */
export function split(l: PaneLayout, k: string, pane: string, edge: Edge, order: string[]): PaneLayout {
  const from = l.where[k];
  if (!from || !panesOf(l.root).includes(pane)) return l;
  if (from === pane && tabsIn(l, pane, order).length < 2) return l;
  const id = newPaneId(l);
  const dir: Dir = edge === "left" || edge === "right" ? "row" : "col";
  const first = edge === "left" || edge === "top";
  const by: Node = { dir, at: 50, a: first ? { pane: id } : { pane }, b: first ? { pane } : { pane: id } };
  const left = leave(l, k, order);
  return reconcile({ root: replaceLeaf(left.root, pane, by), where: { ...left.where, [k]: id }, active: { ...left.active, [id]: k }, focus: id }, order);
}

/** The split at `path`. */
function at(n: Node, path: Path): Node | null {
  let cur: Node = n;
  for (const c of path) {
    if (isLeaf(cur)) return null;
    cur = c === "a" ? cur.a : cur.b;
  }
  return cur;
}

/** Set a split's divider (percent of the split's size, kept between 5 and 95). */
export function resize(l: PaneLayout, path: Path, pct: number): PaneLayout {
  const target = at(l.root, path);
  if (!target || isLeaf(target)) return l;
  const v = Math.min(MAX_AT, Math.max(MIN_AT, Math.round(pct * 100) / 100));
  const set = (n: Node, rest: string): Node => {
    if (isLeaf(n)) return n;
    if (!rest) return { ...n, at: v };
    return rest[0] === "a" ? { ...n, a: set(n.a, rest.slice(1)) } : { ...n, b: set(n.b, rest.slice(1)) };
  };
  return { ...l, root: set(l.root, path) };
}

/** The pane after `pane`, in reading order (wrapping), for "Move to the next pane". */
export function nextPane(l: PaneLayout, pane: string): string | null {
  const panes = panesOf(l.root);
  if (panes.length < 2) return null;
  return panes[(panes.indexOf(pane) + 1) % panes.length]!;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where each pane and divider goes, in percent of the whole area. Panes are drawn as siblings
 * at these places (not nested), so splitting or resizing never remounts a pane's contents.
 */
export function rects(root: Node): { panes: (Rect & { id: string })[]; dividers: (Rect & { path: Path; dir: Dir; at: number })[] } {
  const panes: (Rect & { id: string })[] = [];
  const dividers: (Rect & { path: Path; dir: Dir; at: number })[] = [];
  const walk = (n: Node, r: Rect, path: Path) => {
    if (isLeaf(n)) return void panes.push({ id: n.pane, ...r });
    dividers.push({ path, dir: n.dir, at: n.at, ...r });
    if (n.dir === "row") {
      const w = (r.w * n.at) / 100;
      walk(n.a, { ...r, w }, `${path}a`);
      walk(n.b, { ...r, x: r.x + w, w: r.w - w }, `${path}b`);
    } else {
      const h = (r.h * n.at) / 100;
      walk(n.a, { ...r, h }, `${path}a`);
      walk(n.b, { ...r, y: r.y + h, h: r.h - h }, `${path}b`);
    }
  };
  walk(root, { x: 0, y: 0, w: 100, h: 100 }, "");
  return { panes, dividers };
}

/** A layout read back from storage, or a fresh one when it is not one. */
export function parseLayout(raw: unknown): PaneLayout {
  const ok = (n: unknown, depth = 0): n is Node => {
    if (!n || typeof n !== "object" || depth > 16) return false;
    const x = n as Record<string, unknown>;
    if (typeof x.pane === "string") return /^p\d+$/.test(x.pane);
    return (x.dir === "row" || x.dir === "col") && typeof x.at === "number" && x.at >= MIN_AT && x.at <= MAX_AT && ok(x.a, depth + 1) && ok(x.b, depth + 1);
  };
  const strings = (r: unknown): Record<string, string> =>
    r && typeof r === "object" ? Object.fromEntries(Object.entries(r as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  if (!raw || typeof raw !== "object") return single();
  const x = raw as Record<string, unknown>;
  if (!ok(x.root)) return single();
  const panes = panesOf(x.root);
  if (new Set(panes).size !== panes.length) return single();
  return { root: x.root, where: strings(x.where), active: strings(x.active), focus: typeof x.focus === "string" && panes.includes(x.focus) ? x.focus : panes[0]! };
}
