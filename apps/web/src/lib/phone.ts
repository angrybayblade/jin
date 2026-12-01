/**
 * Phone layout: below the 760px breakpoint (the same one globals.css uses) jin is three screens,
 * the sidebar, the page and its side panel, switched from a bar at the bottom. The screen shown
 * lives on <html> (data-screen) so the CSS and every control read the same thing.
 */
import { useEffect, useSyncExternalStore } from "react";
import { PHONE_QUERY } from "./layout";

export { PHONE_QUERY };

export const isPhone = () => typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches;

const subscribePhone = (cb: () => void) => {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/** True on a phone-sized window (false on the server and the first paint). */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribePhone, isPhone, () => false);
}

/**
 * A phone shows one of three screens at a time, picked from the bottom bar: the sidebar ("nav"),
 * the page, or the page's side panel. Kept on <html> (data-screen) for the CSS and the controls.
 */
export type Screen = "nav" | "page" | "panel";
const SCREEN_EVENT = "jin-screen";

export const screenNow = (): Screen => {
  const s = typeof document !== "undefined" ? document.documentElement.dataset.screen : undefined;
  return s === "nav" || s === "panel" ? s : "page";
};

export function setScreen(s: Screen) {
  if (s === screenNow()) return;
  document.documentElement.dataset.screen = s;
  // A settings page scrolls as one: the page and its side panel each start at the top.
  for (const el of document.querySelectorAll(".machine-page, .machines-body")) el.scrollTop = 0;
  window.dispatchEvent(new Event(SCREEN_EVENT));
}

/** The phone screen shown now. */
export function useScreen(): Screen {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener(SCREEN_EVENT, cb);
      return () => window.removeEventListener(SCREEN_EVENT, cb);
    },
    screenNow,
    () => "page" as Screen,
  );
}

/** The sidebar as the phone's nav screen (what used to be a drawer): open is that screen, closed goes back to the page. */
export const drawerOpen = () => screenNow() === "nav";

export function setDrawer(open: boolean) {
  if (open) setScreen("nav");
  else if (screenNow() === "nav") setScreen("page");
}

/** Whether the sidebar is the screen shown. */
export function useDrawer(): boolean {
  return useScreen() === "nav";
}

/**
 * What the page's side panel is called, while the page has one (the bottom bar's third button
 * opens it; without one the button is off). A page registers it while it is shown.
 */
const PANEL_EVENT = "jin-panel";
export const panelNow = () => (typeof document !== "undefined" ? (document.documentElement.dataset.panel ?? null) : null);

export function usePanelName(): string | null {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener(PANEL_EVENT, cb);
      return () => window.removeEventListener(PANEL_EVENT, cb);
    },
    panelNow,
    () => null,
  );
}

/** While mounted, the page has a side panel called `name`. */
export function usePhonePanel(name: string | null) {
  useEffect(() => {
    if (!name) return;
    const r = document.documentElement;
    r.dataset.panel = name;
    window.dispatchEvent(new Event(PANEL_EVENT));
    return () => {
      if (r.dataset.panel !== name) return;
      delete r.dataset.panel;
      // A page without a panel cannot stay on the panel screen.
      if (screenNow() === "panel") setScreen("page");
      window.dispatchEvent(new Event(PANEL_EVENT));
    };
  }, [name]);
}
