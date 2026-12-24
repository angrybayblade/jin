import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { body, HttpError, json, type Router } from "./http";
import type { IssueDetails } from "./trackers";

/**
 * jin's connection to Plane (plane.so, or a self-hosted Plane): where it is, which of its
 * workspaces, and a personal API key, so a work item's title and state can be shown (a task's
 * issue, an @mention). One per machine, in $JIN_HOME/plane.json (mode 0600: the key is a secret),
 * because a machine's own workspaces read their issues there.
 *
 *   url        the web app: https://app.plane.so, or your own (https://plane.example.com)
 *   workspace  its slug, as in the web app's links: <url>/<workspace>/browse/PROJ-12/
 *   apiKey     Profile settings → Personal access tokens; sent as X-Api-Key, never shown again
 *
 * FYI: the API is Plane's v2 (`/api/v2/...`). Plane Cloud serves it on api.plane.so; a
 * self-hosted Plane on its own address.
 */
export interface PlaneSettings {
  url: string;
  workspace: string;
  apiKey: string;
}

/** What the app is shown: never the key. */
export interface PlaneView {
  url: string | null;
  workspace: string | null;
  connected: boolean;
}

export const PLANE_CLOUD = "https://app.plane.so";
const LOOKUP_MS = 10_000;
const SLUG = /^[\w-]{1,100}$/;

/** The web app's address, cleaned: an origin (plus a path prefix, for a Plane behind one), no trailing slash. */
export function planeUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim() || PLANE_CLOUD);
  } catch {
    throw new Error(`not a web address: ${raw}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Plane's address must start with https:// (or http:// on your own network)");
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** Where its API is: Plane Cloud's on api.plane.so, a self-hosted one's on its own address. */
export const planeApi = (url: string) => (new URL(url).hostname === "app.plane.so" ? "https://api.plane.so" : url);

/** A work item's page in the web app. */
export const planeItemUrl = (s: Pick<PlaneSettings, "url" | "workspace">, id: string) => `${s.url}/${s.workspace}/browse/${id}/`;

export class Plane {
  private file: string;
  private settings: PlaneSettings | null;

  constructor(
    home: string,
    private fetcher: typeof fetch = fetch,
  ) {
    this.file = join(home, "plane.json");
    this.settings = this.read();
  }

  private read(): PlaneSettings | null {
    if (!existsSync(this.file)) return null;
    try {
      const s = JSON.parse(readFileSync(this.file, "utf8")) as Partial<PlaneSettings>;
      return s.url && s.workspace && s.apiKey ? { url: s.url, workspace: s.workspace, apiKey: s.apiKey } : null;
    } catch {
      return null;
    }
  }

  view(): PlaneView {
    const s = this.settings;
    return { url: s?.url ?? null, workspace: s?.workspace ?? null, connected: Boolean(s) };
  }

  /** Where the web app is and which workspace, for links (no key needed). */
  site(): Pick<PlaneSettings, "url" | "workspace"> | null {
    return this.settings ? { url: this.settings.url, workspace: this.settings.workspace } : null;
  }

  private async call<T>(s: PlaneSettings, path: string): Promise<{ status: number; body: T | null }> {
    const r = await this.fetcher(`${planeApi(s.url)}/api/v2${path}`, { headers: { "X-Api-Key": s.apiKey, accept: "application/json" }, signal: AbortSignal.timeout(LOOKUP_MS) });
    return { status: r.status, body: r.ok ? ((await r.json()) as T) : null };
  }

  /** Connect, or change where: checks the key with Plane (who it belongs to) before keeping anything. An empty key keeps the one kept. */
  async connect(input: { url?: string; workspace?: string; apiKey?: string }): Promise<PlaneView & { account: string }> {
    const url = planeUrl(String(input.url ?? ""));
    const workspace = String(input.workspace ?? "").trim();
    if (!SLUG.test(workspace)) throw new Error("the workspace is its slug, as in your Plane links: app.plane.so/<workspace>/…");
    const apiKey = String(input.apiKey ?? "").trim() || this.settings?.apiKey || "";
    if (!apiKey) throw new Error("paste a personal access token (Plane: Profile settings → Personal access tokens)");
    const s: PlaneSettings = { url, workspace, apiKey };
    const me = await this.call<{ display_name?: string; email?: string }>(s, "/users/me/").catch((err) => {
      throw new Error(`could not reach Plane at ${planeApi(url)}: ${err instanceof Error ? err.message : String(err)}`);
    });
    if (me.status === 401 || me.status === 403) throw new Error("Plane refused the token: check it, or make a new one");
    if (!me.body) throw new Error(`Plane answered ${me.status} at ${planeApi(url)}: is this its address?`);
    // FYI: the workspace's slug is not checked here (a wrong one shows as work items not found).
    this.save(s);
    return { ...this.view(), account: me.body.display_name || me.body.email || "you" };
  }

  disconnect() {
    this.settings = null;
    rmSync(this.file, { force: true });
  }

  private save(s: PlaneSettings) {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.settings = s;
  }

  /** A work item by its id (PROJ-12), as it is now; null when it is not found or Plane is not connected. */
  async lookup(id: string): Promise<IssueDetails | null> {
    const s = this.settings;
    if (!s) return null;
    const r = await this.call<{ name?: string; state?: { name?: string }; assignees?: { display_name?: string }[] }>(s, `/workspaces/${s.workspace}/work-items/${encodeURIComponent(id)}/?expand=state,assignees`);
    if (!r.body) return null;
    return { title: r.body.name ?? id, url: planeItemUrl(s, id), state: r.body.state?.name ?? null, assignee: r.body.assignees?.[0]?.display_name ?? null, team: id.replace(/-\d+$/, "") };
  }
}

export function planeRoutes(router: Router, plane: Plane) {
  router
    .on("GET", "/api/plane", () => json(plane.view()))
    .on("PUT", "/api/plane", async (req) => {
      try {
        return json(await plane.connect(await body(req)));
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
    })
    .on("DELETE", "/api/plane", () => {
      plane.disconnect();
      return json(plane.view());
    });
}
