import type { IssueDetails, IssueTracker } from "./types";

/**
 * Plane (plane.so, or a self-hosted Plane): work items with ids like PROJ-12, pages at
 * <url>/<workspace>/browse/PROJ-12/. Where Plane is comes from its connection (plane.ts); a
 * link from Plane Cloud is known without one.
 *
 * FYI: Plane's ids look like Linear's. A workspace uses one tracker, so an id is read with that
 * one; a link says which by its address.
 */
export function planeTracker(deps: { site?: () => { url: string; workspace: string } | null; lookup?: (id: string) => Promise<IssueDetails | null> } = {}): IssueTracker {
  const ID = /^([A-Za-z][A-Za-z0-9]*-\d+)$/;
  const hosts = () => new Set(["app.plane.so", ...(deps.site?.() ? [new URL(deps.site()!.url).host] : [])]);
  return {
    id: "plane",
    label: "Plane",
    noun: "Plane work item",
    idHint: "PROJ-12",
    parseId: (text) => ID.exec(text.trim())?.[1]?.toUpperCase() ?? null,
    parseUrl: (u) => (hosts().has(u.host) ? (/\/[\w-]+\/browse\/([A-Za-z][A-Za-z0-9]*-\d+)\/?$/.exec(u.pathname)?.[1]?.toUpperCase() ?? null) : null),
    urlOf: (id) => {
      const s = deps.site?.();
      return s ? `${s.url}/${s.workspace}/browse/${id}/` : null;
    },
    lookup: deps.lookup,
    howToRead: (id) => `the Plane tools (Plane's MCP server): the work item ${id} and its comments`,
    howToClose:
      "with the Plane tools (Plane's MCP server): if the work item's state is not in the Completed or Cancelled group, move it to the project's Completed state (Done) and add a one-line comment linking the merged pull requests",
  };
}
