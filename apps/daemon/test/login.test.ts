import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router } from "../src/http";
import { loginRoutes, readLogin, totp } from "../src/login";

const setUp = () => {
  const home = mkdtempSync(join(tmpdir(), "jin-login-"));
  const router = new Router();
  const told: string[] = [];
  loginRoutes(router, home, () => "home", (n) => told.push(n.title));
  const call = async (method: string, path: string, json?: unknown) => {
    const url = new URL(path, "http://x");
    const m = router.match(method, url.pathname)!;
    try {
      const res = await m.handler(new Request(url, { method, ...(json ? { body: JSON.stringify(json) } : {}) }), m.params, url);
      return { status: res.status, body: (await res.json()) as any };
    } catch (err) {
      return { status: (err as { status: number }).status, body: null };
    }
  };
  // A browser at the public address asks; jin on your Mac approves (or denies) it.
  const ask = async (words = "amber birch") => (await call("POST", "/api/login/claim", { device: "Safari on iPhone", source: "203.0.113.1", words })).body as { token: string; words: string };
  const waiting = async () => (await call("GET", "/api/login")).body.claims as { id: string; words: string; device: string; source: string }[];
  const decide = async (words: string, approve: boolean) => call("POST", "/api/login/claim/decide", { id: (await waiting()).find((c) => c.words === words)!.id, approve });
  const claim = async (words = "amber birch") => {
    const { token } = await ask(words);
    expect((await decide(words, true)).status).toBe(200);
    return token;
  };
  return { home, call, ask, waiting, decide, claim, told };
};

test("claiming the sign-in: a browser asks, your Mac approves (the same words), then a password and the new authenticator confirmed with a code; nothing kept before that", async () => {
  const { home, call, ask, waiting, decide, claim, told } = setUp();
  expect((await call("POST", "/api/login/claim/status", { token: "made-up" })).status).toBe(403);
  const { token, words } = await ask();
  expect(words).toBe("amber birch");
  expect(statSync(join(home, "login-claim.json")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(home, "login-claim.json"), "utf8")).not.toContain(token);
  // Your Mac hears of it, and sees it with the words; nothing is set until it approves.
  expect(told).toEqual(["Claim waiting for approval"]);
  expect(await waiting()).toEqual([expect.objectContaining({ device: "Safari on iPhone", source: "203.0.113.1", words: "amber birch" })]);
  expect((await call("POST", "/api/login/claim/status", { token })).body).toEqual({ state: "waiting", words: "amber birch", enrolled: false, hasPassword: false, label: "home" });
  expect((await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).status).toBe(403);
  expect((await decide("amber birch", true)).status).toBe(200);
  expect(await waiting()).toEqual([]);
  expect((await call("POST", "/api/login/claim/decide", { id: "made-up", approve: true })).status).toBe(409);
  expect((await call("POST", "/api/login/claim/status", { token })).body.state).toBe("approved");
  expect((await call("POST", "/api/login/claim/start", { token, password: "short" })).status).toBe(400);
  expect((await call("POST", "/api/login/claim/start", { token, password: "x".repeat(1025) })).status).toBe(400);
  expect((await call("POST", "/api/login/claim/finish", { token, code: "123456" })).status).toBe(409);
  const { secret } = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  expect(readLogin(home)).toBeNull();
  // Started again: a new authenticator replaces the one not yet confirmed.
  const again = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  expect(again.secret).not.toBe(secret);
  const code = totp(again.secret, Math.floor(Date.now() / 30_000));
  expect((await call("POST", "/api/login/claim/finish", { token, code })).status).toBe(200);
  const l = readLogin(home)!;
  expect(l.secret).toBe(again.secret);
  expect(l.password).toMatch(/^scrypt:32768:8:1:/);
  expect(l.sessions).toEqual({});
  // Done: the claim works no more.
  expect((await call("POST", "/api/login/claim/status", { token })).status).toBe(403);
  expect((await call("GET", "/api/login")).body).toMatchObject({ enrolled: true, hasPassword: true, claims: [] });
  // Denied: the browser hears so, and sets nothing.
  const { token: theirs } = await ask("iris jade");
  expect((await decide("iris jade", false)).status).toBe(200);
  expect((await call("POST", "/api/login/claim/status", { token: theirs })).body.state).toBe("denied");
  expect((await call("POST", "/api/login/claim/password", { token: theirs, password: "another long passphrase" })).status).toBe(403);
  // A new password alone signs every device out.
  writeFileSync(join(home, "login.json"), JSON.stringify({ ...l, sessions: { abcdefgh: { createdAt: "", seenAt: "", agent: "" } } }));
  const third = await claim("sage tide");
  expect((await call("POST", "/api/login/claim/password", { token: third, password: "another long passphrase" })).status).toBe(200);
  const after = readLogin(home)!;
  expect(after.password).not.toBe(l.password);
  expect(after.secret).toBe(l.secret);
  expect(after.sessions).toEqual({});
  expect(after.key).not.toBe(l.key);
});

test("a claim: five wrong codes spend it, at most five wait at once, and it expires after 15 minutes", async () => {
  const { call, ask, waiting, claim } = setUp();
  const token = await claim();
  const { secret } = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  const step = Math.floor(Date.now() / 30_000);
  const right = new Set([step - 1, step, step + 1].map((s) => totp(secret, s)));
  const wrong = ["000000", "111111", "222222", "333333", "444444", "555555"].filter((c) => !right.has(c));
  for (let i = 0; i < 4; i++) expect((await call("POST", "/api/login/claim/finish", { token, code: wrong[i] })).status).toBe(401);
  expect((await call("POST", "/api/login/claim/finish", { token, code: wrong[4] })).status).toBe(401);
  expect((await call("POST", "/api/login/claim/finish", { token, code: totp(secret, step) })).status).toBe(403);
  // Anyone at the address can ask: five wait at most.
  for (let i = 0; i < 5; i++) await ask(`w${i}`);
  expect((await call("POST", "/api/login/claim", { device: "x", source: "y", words: "z" })).status).toBe(429);
  const later = (await waiting())[0]!;
  setSystemTime(new Date(Date.now() + 15 * 60_000 + 1000));
  try {
    expect(await waiting()).toEqual([]);
    expect((await call("POST", "/api/login/claim/decide", { id: later.id, approve: true })).status).toBe(409);
  } finally {
    setSystemTime();
  }
});


test("jin on your Mac sees the sign-ins waiting at the home's address and approves or denies them", async () => {
  const { home, call, claim } = setUp();
  const token = await claim();
  const { secret } = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  await call("POST", "/api/login/claim/finish", { token, code: totp(secret, Math.floor(Date.now() / 30_000)) });
  // The web server writes the requests (apps/web/src/lib/login.ts); an old one has expired.
  const now = Date.now();
  const request = (at: number, words: string) => ({ at, agent: "Mozilla/5.0 (iPhone)", source: "203.0.113.1", words, state: "waiting" });
  writeFileSync(join(home, "login.json"), JSON.stringify({ ...readLogin(home)!, requests: { one: request(now, "amber birch"), two: request(now, "iris jade"), old: request(now - 6 * 60_000, "sage tide") } }));
  expect((await call("GET", "/api/login")).body.requests).toEqual([expect.objectContaining({ id: "one", words: "amber birch", agent: "Mozilla/5.0 (iPhone)" }), expect.objectContaining({ id: "two", words: "iris jade" })]);
  expect((await call("POST", "/api/login/requests/one", { approve: true })).status).toBe(200);
  expect((await call("POST", "/api/login/requests/two", { approve: false })).status).toBe(200);
  expect(readLogin(home)!.requests).toMatchObject({ one: { state: "approved" }, two: { state: "denied" } });
  expect((await call("GET", "/api/login")).body.requests).toEqual([]);
  for (const id of ["one", "old", "made-up"]) expect((await call("POST", `/api/login/requests/${id}`, { approve: true })).status).toBe(409);
});
