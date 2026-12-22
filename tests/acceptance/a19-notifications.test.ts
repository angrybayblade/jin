// A19: finished chat turns and task setups notify; what is on screen does not.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scripted, setupEnv, startDaemon, until, type Daemon, type TestEnv } from "./helpers";

let env: TestEnv;
let d: Daemon;
const log = () => (existsSync(join(env.home, "notifications.log")) ? readFileSync(join(env.home, "notifications.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

beforeAll(async () => {
  env = setupEnv();
  d = await startDaemon(env);
});
afterAll(async () => {
  await d.stop();
  env.cleanup();
});

test("A19 a finished chat turn notifies with its answer, unless you are watching that chat", async () => {
  const c = await d.json("/api/chats", { method: "POST", json: { kind: "jin", prompt: scripted([{ text: "Here is **your** catch-up." }]) } });
  await until(() => log().length === 1, 15000, "notification");
  expect(log()[0]).toMatchObject({ title: "jin", body: "Here is your catch-up.", path: "/", chat: c.id, sound: true });

  // Watching that chat: the next turn is not announced.
  await d.json("/api/presence", { method: "POST", json: { path: "/", chat: c.id, focused: true } });
  await d.json(`/api/sessions/${c.id}/messages`, { method: "POST", json: { prompt: scripted([{ text: "more" }]) } });
  await until(async () => (await d.json(`/api/sessions/${c.id}`)).state === "idle", 15000, "turn");
  await Bun.sleep(300);
  expect(log()).toHaveLength(1);

  // Turned off: nothing; the desk agent's turn is labelled Desk.
  await d.json("/api/presence", { method: "POST", json: { path: "/", focused: false } });
  await d.json("/api/notifications", { method: "PATCH", json: { enabled: false } });
  const off = await d.json("/api/chats", { method: "POST", json: { kind: "jin", prompt: scripted([{ text: "quiet" }]) } });
  await until(async () => (await d.json(`/api/sessions/${off.id}`)).state === "idle", 15000, "turn");
  await d.json("/api/notifications", { method: "PATCH", json: { enabled: true, sound: false } });
  await d.json("/api/chats", { method: "POST", json: { kind: "desk", prompt: scripted([{ text: "2 threads need you" }]) } });
  await until(() => log().length === 2, 15000, "desk notification");
  expect(log()[1]).toMatchObject({ title: "Desk", body: "2 threads need you", path: "/desk", sound: false });
});

test("A19 a task setup notifies when it is ready", async () => {
  await d.json("/api/task-jobs", { method: "POST", json: { id: "N-1", repos: ["platform"], slug: "notify me" } });
  await until(() => log().some((n) => n.title === "N-1 is ready"), 20000, "setup notification");
  expect(log().find((n) => n.title === "N-1 is ready")).toMatchObject({ subtitle: "notify me", path: "/t/N-1" });
});

test("A19 phones: the daemon hands out its push key, keeps a device (0600) and forgets it; a Mac's forwarded notice needs a phone", async () => {
  const { createECDH, randomBytes } = await import("node:crypto");
  const { statSync } = await import("node:fs");
  const first = await d.json("/api/notifications/push");
  // The uncompressed P-256 public key, base64url: what a browser subscribes with. The same each time.
  expect(Buffer.from(first.key, "base64url")).toHaveLength(65);
  expect((await d.json("/api/notifications/push")).key).toBe(first.key);
  expect(first.devices).toEqual([]);

  const phone = createECDH("prime256v1");
  phone.generateKeys();
  const keys = { p256dh: phone.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  // Only a known push service: the daemon posts to the endpoint.
  const bad = await d.api("/api/notifications/push", { method: "POST", json: { subscription: { endpoint: "https://example.com/x", keys }, label: "x", origin: "https://jin.example.com" } });
  expect(bad.status).toBe(400);
  const added = await d.json("/api/notifications/push", { method: "POST", json: { subscription: { endpoint: "https://web.push.apple.com/QWxs", keys }, label: "iPhone", origin: "https://jin.example.com" } });
  expect(added.devices).toMatchObject([{ label: "iPhone" }]);
  expect(statSync(join(env.home, "push.json")).mode & 0o777).toBe(0o600);
  // The endpoint (a capability) never comes back out.
  expect(JSON.stringify(added)).not.toContain("web.push.apple.com");
  expect((await d.json(`/api/notifications/push/${added.devices[0].id}`, { method: "DELETE" })).devices).toEqual([]);

  // Forwarded by a Mac: for phones only, and there are none now; never shown here.
  const before = log().length;
  expect(await d.json("/api/notifications/forward", { method: "POST", json: { machine: "mac", notice: { key: "term:t1:done", title: "P-1 · Claude 1", body: "done", path: "/t/P-1" } } })).toEqual({ sent: false, skipped: "no phones" });
  await Bun.sleep(200);
  expect(log()).toHaveLength(before);
});
