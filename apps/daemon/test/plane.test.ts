import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Plane, planeApi, planeUrl } from "../src/plane";

/** A Plane that answers as the real one does: /users/me/ for a good key, a work item by its id. */
function fakePlane(key = "good") {
  const calls: { url: string; key: string | null }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const got = new Headers(init?.headers).get("x-api-key");
    calls.push({ url, key: got });
    if (got !== key) return new Response('{"code":"unauthorized"}', { status: 401 });
    if (url.endsWith("/api/v2/users/me/")) return Response.json({ display_name: "sam" });
    const m = /\/api\/v2\/workspaces\/acme\/work-items\/(WEB-\d+)\/\?expand=state,assignees$/.exec(url);
    if (m?.[1] === "WEB-3") return Response.json({ name: "Fix the login", state: { name: "In Progress", group: "started" }, assignees: [{ display_name: "sam" }] });
    return new Response('{"code":"not_found"}', { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

test("Plane's address: Cloud's API is on api.plane.so, a self-hosted one's on its own address", () => {
  expect(planeUrl("")).toBe("https://app.plane.so");
  expect(planeUrl("https://plane.example.com/")).toBe("https://plane.example.com");
  expect(planeApi("https://app.plane.so")).toBe("https://api.plane.so");
  expect(planeApi("https://plane.example.com")).toBe("https://plane.example.com");
  expect(() => planeUrl("ftp://x")).toThrow("must start with https://");
});

test("connecting checks the token with Plane, keeps it in a 0600 file it never shows, and reads work items", async () => {
  const home = mkdtempSync(join(tmpdir(), "jin-plane-"));
  const { fetcher, calls } = fakePlane();
  const plane = new Plane(home, fetcher);
  expect(plane.view()).toEqual({ url: null, workspace: null, connected: false });
  expect(await plane.lookup("WEB-3")).toBeNull();

  await expect(plane.connect({ url: "https://plane.example.com", workspace: "acme", apiKey: "bad" })).rejects.toThrow("Plane refused the token");
  await expect(plane.connect({ url: "", workspace: "a/b", apiKey: "good" })).rejects.toThrow("the workspace is its slug");
  expect(existsSync(join(home, "plane.json"))).toBe(false);

  expect(await plane.connect({ url: "https://plane.example.com", workspace: "acme", apiKey: "good" })).toEqual({ url: "https://plane.example.com", workspace: "acme", connected: true, account: "sam" });
  expect(calls.at(-1)).toEqual({ url: "https://plane.example.com/api/v2/users/me/", key: "good" });
  expect(statSync(join(home, "plane.json")).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(plane.view())).not.toContain("good");

  expect(await plane.lookup("WEB-3")).toEqual({ title: "Fix the login", url: "https://plane.example.com/acme/browse/WEB-3/", state: "In Progress", assignee: "sam", team: "WEB" });
  expect(await plane.lookup("WEB-4")).toBeNull();

  // An empty token keeps the one kept; a new jin reads it back.
  await plane.connect({ url: "https://plane.example.com", workspace: "acme", apiKey: "" });
  expect(new Plane(home, fetcher).view().connected).toBe(true);
  expect(JSON.parse(readFileSync(join(home, "plane.json"), "utf8")).apiKey).toBe("good");

  plane.disconnect();
  expect(existsSync(join(home, "plane.json"))).toBe(false);
  expect(plane.view().connected).toBe(false);
});
