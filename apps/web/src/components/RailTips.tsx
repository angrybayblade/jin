"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

type Tip = { text: string; x: number; y: number; left?: boolean };

const ITEM = ".sidebar :is(.nav-item, .sidebar-bottom button, .sidebar-bottom a, .sidebar-top button)";

/** A room's agents collapsed to a rail: on the right of the page, so their names show to its left. */
const ROOM_ITEM = ".room.is-roster .room-side :is(.room-agent-main, .room-side-toggle)";
/** The rail's width in 18-room.css, with room to spare: wider than this, the roster is not collapsed. */
const ROOM_RAIL_MAX = 60;

/** The rail item under the pointer, if its rail is collapsed. */
function itemAt(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  if (document.documentElement.dataset.sidebar === "collapsed") {
    const el = target.closest(ITEM);
    if (el) return el;
  }
  const el = target.closest(ROOM_ITEM);
  return el && el.closest(".room-side")!.clientWidth <= ROOM_RAIL_MAX ? el : null;
}

/** What a rail item is: its label (hidden in the rail), else its own title or aria-label. */
function textOf(el: Element): string {
  const agent = [...el.querySelectorAll(".room-agent-name, .room-agent-state")].map((n) => n.textContent?.replace(/\s+/g, " ").trim()).filter(Boolean).join(" · ");
  if (agent) return agent;
  const label = el.querySelector(".nav-label")?.textContent?.replace(/\s+/g, " ").trim();
  return label || el.getAttribute("data-rail-title") || el.getAttribute("aria-label") || "";
}

/**
 * The collapsed sidebar shows only icons: hovering one shows its name to the right, at once,
 * in place of the system tooltips (which name the status mark, not the item). A room's
 * collapsed agents do the same, to the left.
 */
export function RailTips() {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    let current: Element | null = null;
    // The system tooltips inside the item would show too: their titles step aside while hovered.
    const stash = (el: Element) =>
      [el, ...el.querySelectorAll("[title]")].forEach((n) => {
        const t = n.getAttribute("title");
        if (t === null) return;
        n.setAttribute("data-rail-title", t);
        n.removeAttribute("title");
      });
    const restore = (el: Element) =>
      [el, ...el.querySelectorAll("[data-rail-title]")].forEach((n) => {
        const t = n.getAttribute("data-rail-title");
        if (t === null) return;
        n.setAttribute("title", t);
        n.removeAttribute("data-rail-title");
      });
    const leave = () => {
      if (current) restore(current);
      current = null;
      setTip(null);
    };
    const over = (e: PointerEvent) => {
      const el = itemAt(e.target);
      if (el === current) return;
      leave();
      if (!el) return;
      stash(el);
      const text = textOf(el);
      if (!text) return restore(el);
      current = el;
      const r = el.getBoundingClientRect();
      const room = el.closest(".room-side");
      if (room) return setTip({ text, x: room.getBoundingClientRect().left - 6, y: r.top + r.height / 2, left: true });
      const side = document.querySelector(".sidebar")?.getBoundingClientRect().right ?? r.right;
      setTip({ text, x: side + 6, y: r.top + r.height / 2 });
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", leave);
    window.addEventListener("blur", leave);
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      leave();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", leave);
      window.removeEventListener("blur", leave);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, []);
  if (!tip) return null;
  // On the body: the sidebar's own layer sits under the panes.
  return createPortal(
    <div className={`rail-tip${tip.left ? " is-left" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </div>,
    document.body,
  );
}
