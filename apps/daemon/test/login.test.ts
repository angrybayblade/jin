import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router } from "../src/http";
import { loginRoutes, readLogin, totp } from "../src/login";

const setUp = () => {
  const home = mkdtempSync(join(tmpdir(), "jin-login-"));
  const router = new Router();
  loginRoutes(router, home, () => "home");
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
  const claim = async () => (await call("POST", "/api/login/claim")).body.token as string;
  return { home, call, claim };
};

test("claiming the sign-in: a one-time link, a password, then the new authenticator confirmed with a code; nothing kept before that", async () => {
  const { home, call, claim } = setUp();
  expect((await call("POST", "/api/login/claim/status", { token: "made-up" })).status).toBe(403);
  const token = await claim();
  expect(statSync(join(home, "login-claim.json")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(home, "login-claim.json"), "utf8")).not.toContain(token);
  expect((await call("POST", "/api/login/claim/status", { token })).body).toEqual({ enrolled: false, hasPassword: false, label: "home" });
  expect((await call("POST", "/api/login/claim/start", { token, password: "short" })).status).toBe(400);
  expect((await call("POST", "/api/login/claim/start", { token, password: "x".repeat(1025) })).status).toBe(400);
  expect((await call("POST", "/api/login/claim/finish", { token, code: "123456" })).status).toBe(409);
  const { secret } = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  expect(readLogin(home)).toBeNull();
  // A newer link replaces this one.
  const newer = await claim();
  expect((await call("POST", "/api/login/claim/status", { token })).status).toBe(403);
  const again = (await call("POST", "/api/login/claim/start", { token: newer, password: "correct horse battery" })).body;
  expect(again.secret).not.toBe(secret);
  const code = totp(again.secret, Math.floor(Date.now() / 30_000));
  expect((await call("POST", "/api/login/claim/finish", { token: newer, code })).status).toBe(200);
  const l = readLogin(home)!;
  expect(l.secret).toBe(again.secret);
  expect(l.password).toMatch(/^scrypt:32768:8:1:/);
  expect(l.sessions).toEqual({});
  // Used: the link works no more.
  expect((await call("POST", "/api/login/claim/status", { token: newer })).status).toBe(403);
  expect((await call("GET", "/api/login")).body).toMatchObject({ enrolled: true, hasPassword: true, claimOpen: false });
  // A new password alone signs every device out.
  writeFileSync(join(home, "login.json"), JSON.stringify({ ...l, sessions: { abcdefgh: { createdAt: "", seenAt: "", agent: "" } } }));
  const third = await claim();
  expect((await call("GET", "/api/login")).body.claimOpen).toBe(true);
  expect((await call("POST", "/api/login/claim/password", { token: third, password: "another long passphrase" })).status).toBe(200);
  const after = readLogin(home)!;
  expect(after.password).not.toBe(l.password);
  expect(after.secret).toBe(l.secret);
  expect(after.sessions).toEqual({});
  expect(after.key).not.toBe(l.key);
});

test("a claim link: five wrong codes spend it, and it expires after 15 minutes", async () => {
  const { call, claim } = setUp();
  const token = await claim();
  const { secret } = (await call("POST", "/api/login/claim/start", { token, password: "correct horse battery" })).body;
  const step = Math.floor(Date.now() / 30_000);
  const right = new Set([step - 1, step, step + 1].map((s) => totp(secret, s)));
  const wrong = ["000000", "111111", "222222", "333333", "444444", "555555"].filter((c) => !right.has(c));
  for (let i = 0; i < 4; i++) expect((await call("POST", "/api/login/claim/finish", { token, code: wrong[i] })).status).toBe(401);
  expect((await call("POST", "/api/login/claim/finish", { token, code: wrong[4] })).status).toBe(401);
  expect((await call("POST", "/api/login/claim/finish", { token, code: totp(secret, step) })).status).toBe(403);
  const later = await claim();
  setSystemTime(new Date(Date.now() + 15 * 60_000 + 1000));
  try {
    expect((await call("POST", "/api/login/claim/status", { token: later })).status).toBe(403);
    expect((await call("GET", "/api/login")).body.claimOpen).toBe(false);
  } finally {
    setSystemTime();
  }
});
