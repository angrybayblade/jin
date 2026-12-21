import { AdapterError, type TaskKind } from "./types";

/**
 * The id jin gives the next review or scratch task in a workspace that does not number its own:
 * REV-<month><day><n> or EXP-<month><day><n>, the first one `taken` says is free.
 * (A change task's id is the user's, or its issue's.)
 */
export function numberedTaskId(kind: TaskKind, taken: (id: string) => boolean, now = new Date()): string {
  if (kind === "change") throw new AdapterError("only review and scratch tasks are numbered by the workspace");
  const prefix = `${kind === "scratch" ? "EXP" : "REV"}-${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  for (let n = 1; n < 100; n++) {
    const id = `${prefix}${String(n).padStart(2, "0")}`;
    if (!taken(id)) return id;
  }
  throw new AdapterError(`too many ${kind} tasks today`);
}
