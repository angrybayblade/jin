import { describe, expect, test } from "bun:test";
import { activate, focusPane, leave, move, nextPane, panesOf, parseLayout, reconcile, rects, resize, shownIn, single, split, tabsIn, type PaneLayout } from "../src/lib/pane-layout";

const order = ["t:a", "t:b", "room", "f:x.ts"];
const placed = (): PaneLayout => reconcile(single(), order);

describe("pane layout", () => {
  test("new tabs go to the focused pane; reconcile is stable", () => {
    const l = placed();
    expect(panesOf(l.root)).toEqual(["p1"]);
    expect(tabsIn(l, "p1", order)).toEqual(order);
    expect(shownIn(l, "p1", order)).toBe("t:a");
    expect(reconcile(l, order)).toBe(l);
  });

  test("split right moves the tab into a new pane beside it", () => {
    const l = split(placed(), "f:x.ts", "p1", "right", order);
    expect(l.root).toEqual({ dir: "row", at: 50, a: { pane: "p1" }, b: { pane: "p2" } });
    expect(tabsIn(l, "p2", order)).toEqual(["f:x.ts"]);
    expect(tabsIn(l, "p1", order)).toEqual(["t:a", "t:b", "room"]);
    expect(l.focus).toBe("p2");
    expect(shownIn(l, "p2", order)).toBe("f:x.ts");
  });

  test("split top puts the new pane first, stacked", () => {
    const l = split(placed(), "t:b", "p1", "top", order);
    expect(l.root).toEqual({ dir: "col", at: 50, a: { pane: "p2" }, b: { pane: "p1" } });
  });

  test("splitting a pane's only tab does nothing", () => {
    const l = split(placed(), "f:x.ts", "p1", "right", order);
    expect(split(l, "f:x.ts", "p2", "bottom", order)).toBe(l);
  });

  test("a tab can split another pane; nested splits", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = split(l, "room", "p2", "bottom", order);
    expect(l.root).toEqual({ dir: "row", at: 50, a: { pane: "p1" }, b: { dir: "col", at: 50, a: { pane: "p2" }, b: { pane: "p3" } } });
    expect(tabsIn(l, "p3", order)).toEqual(["room"]);
  });

  test("moving the last tab out of a pane closes it", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = move(l, "f:x.ts", "p1", order);
    expect(l.root).toEqual({ pane: "p1" });
    expect(l.focus).toBe("p1");
    expect(shownIn(l, "p1", order)).toBe("f:x.ts");
  });

  test("closing the last tab of a pane closes the pane; its sibling takes the space", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = split(l, "room", "p2", "bottom", order);
    const open = order.filter((k) => k !== "room");
    l = reconcile(l, open);
    expect(l.root).toEqual({ dir: "row", at: 50, a: { pane: "p1" }, b: { pane: "p2" } });
    expect(l.where.room).toBeUndefined();
  });

  test("the last pane stays, even empty", () => {
    expect(reconcile(placed(), []).root).toEqual({ pane: "p1" });
  });

  test("leave shows the neighbour within the same pane", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = activate(l, "t:b");
    l = leave(l, "t:b", order);
    expect(l.active.p1).toBe("room");
    l = leave(activate(l, "room"), "room", order);
    expect(l.active.p1).toBe("t:b");
  });

  test("activate shows a tab where it is, and focuses that pane", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = activate(l, "t:b");
    expect(l.focus).toBe("p1");
    expect(l.active.p1).toBe("t:b");
    l = activate(l, "f:x.ts");
    expect(l.focus).toBe("p2");
  });

  test("a new tab opens in the focused pane", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    const more = [...order, "t:c"];
    l = activate(reconcile(l, more), "t:c");
    expect(l.where["t:c"]).toBe("p2");
    expect(shownIn(l, "p2", more)).toBe("t:c");
  });

  test("resize clamps, and finds nested splits by path", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = split(l, "room", "p2", "bottom", order);
    l = resize(l, "", 120);
    l = resize(l, "b", 30.456);
    expect(l.root).toMatchObject({ at: 95, b: { at: 30.46 } });
    expect(resize(l, "a", 40)).toEqual(l); // a leaf: nothing to resize
  });

  test("rects place panes and dividers in percent", () => {
    let l = split(placed(), "f:x.ts", "p1", "right", order);
    l = split(l, "room", "p2", "bottom", order);
    l = resize(l, "", 60);
    const r = rects(l.root);
    expect(r.panes).toEqual([
      { id: "p1", x: 0, y: 0, w: 60, h: 100 },
      { id: "p2", x: 60, y: 0, w: 40, h: 50 },
      { id: "p3", x: 60, y: 50, w: 40, h: 50 },
    ]);
    expect(r.dividers.map((d) => [d.path, d.dir])).toEqual([
      ["", "row"],
      ["b", "col"],
    ]);
  });

  test("nextPane wraps; focusPane ignores unknown panes", () => {
    const l = split(placed(), "f:x.ts", "p1", "right", order);
    expect(nextPane(l, "p1")).toBe("p2");
    expect(nextPane(l, "p2")).toBe("p1");
    expect(nextPane(placed(), "p1")).toBeNull();
    expect(focusPane(l, "p9")).toBe(l);
  });

  test("parseLayout keeps a valid layout and drops a broken one", () => {
    const l = split(placed(), "f:x.ts", "p1", "right", order);
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
    expect(parseLayout(null)).toEqual(single());
    expect(parseLayout({ root: { dir: "row", at: 50, a: { pane: "p1" }, b: { pane: "p1" } } })).toEqual(single());
    expect(parseLayout({ root: { dir: "diag", at: 50, a: { pane: "p1" }, b: { pane: "p2" } } })).toEqual(single());
    // Tabs and panes that are gone are dropped by reconcile.
    const back = reconcile(parseLayout({ ...l, where: { ...l.where, "t:gone": "p7" }, focus: "p9" }), order);
    expect(back.where["t:gone"]).toBeUndefined();
    expect(back.focus).toBe("p1");
  });
});
