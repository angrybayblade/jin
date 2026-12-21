"use client";
/**
 * The agent sessions on screen, so jin does not notify about a session you are watching. A task
 * split into panes can show several; the focused pane's comes first.
 */
let terminals: string[] = [];
export const setVisibleTerminals = (ids: string[]) => {
  if (ids.length === terminals.length && ids.every((id, i) => id === terminals[i])) return;
  terminals = ids;
  window.dispatchEvent(new Event("jin:presence"));
};
/** The focused one (what an older daemon understands). */
export const activeTerminal = (): string | null => terminals[0] ?? null;
export const visibleTerminals = (): string[] => terminals;
