/**
 * The sign-in for jin reached from another device (not 127.0.0.1): your password and a TOTP code
 * from your authenticator (or a recovery code in its place), then a session cookie for that device. The pages
 * (src/proxy.ts), the live-connection relay (server.ts) and the sign-in route share this.
 * Set up from jin on your Mac (the daemon writes $JIN_HOME/login.json: apps/daemon/src/login.ts);
 * here codes are checked and devices signed in. No dependencies beyond Node's own.
 *
 * - A code is good for the current 30-second step and the one either side, and only once.
 * - Five wrong passwords in ten minutes lock out the place they came from (`source`) for fifteen:
 *   whoever guesses locks out only themselves, never you on your phone.
 * - Five wrong codes after the right password lock it for every device: only someone with your
 *   password gets that far.
 * - The cookie is the session id and its HMAC (HttpOnly, Secure, SameSite=Strict, 30 days);
 *   a session is good while it is listed in the file and the key that signed it is current.
 * - While another device is signed in, a new one also needs its approval: the password and code
 *   make a request, a signed-in device approves or denies it, and only then does the new one get
 *   its session. Both show the same two words, so you approve the device in front of you, not
 *   someone else's request made at the same time. The first device (none signed in) needs none,
 *   and neither does a recovery code: for when no signed-in device is at hand. Every signed-in
 *   device is trusted to approve (it already opens everything jin does).
 */
import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface LoginFile {
  secret: string;
  password?: string;
  enrolledAt: string;
  recovery: string[];
  key: string;
  sessions: Record<string, { createdAt: string; seenAt: string; agent: string }>;
  /** Sign-ins waiting for a signed-in device's approval, by request id. */
  requests?: Record<string, SignInRequest>;
  lastStep?: number;
  failures?: number[];
  lockedUntil?: number;
  sources?: Record<string, { failures: number[]; lockedUntil?: number }>;
}

interface SignInRequest {
  at: number;
  agent: string;
  source: string;
  /** What the waiting device and the approving one both show. */
  words: string;
  state: "waiting" | "approved" | "denied";
}

export const COOKIE = "jin_session";
/** The device waiting for approval holds its request in this (the request id and its HMAC). */
const WAITING = "jin_waiting";
const DAYS = 30;
/** How long a request waits for approval. */
const REQUEST_MS = 5 * 60_000;
/** Short, distinct words, easy to compare at a glance. */
const WORDS = "amber birch cedar delta ember fern grove harbor iris jade kelp lark maple nova olive pine quartz river sage tide umber violet willow yarrow zinc coral dune flint gale heron ivy juniper".split(" ");
const STEP = 30;
const LOCK_AFTER = 5;
const WINDOW_MS = 10 * 60_000;
const LOCK_MS = 15 * 60_000;

const file = () => join(process.env.JIN_HOME ?? join(homedir(), ".jin"), "login.json");

// Read on every request: kept while the file is unchanged.
let cached: { at: number; login: LoginFile | null } | null = null;
export function readLogin(): LoginFile | null {
  const f = file();
  if (!existsSync(f)) return (cached = null), null;
  const at = statSync(f).mtimeMs;
  if (cached?.at === at) return cached.login;
  let login: LoginFile | null = null;
  try {
    const l = JSON.parse(readFileSync(f, "utf8")) as LoginFile;
    login = l.secret && l.key ? l : null;
  } catch {
    login = null;
  }
  cached = { at, login };
  return login;
}

function write(l: LoginFile) {
  const tmp = `${file()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(l, null, 2), { mode: 0o600 });
  renameSync(tmp, file());
  cached = null;
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function unbase32(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The 6-digit code for a step (RFC 6238 with SHA-1, as authenticators use). */
export function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", unbase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1]! & 15;
  const n = ((mac[at]! & 127) << 24) | (mac[at + 1]! << 16) | (mac[at + 2]! << 8) | mac[at + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

const sign = (key: string, id: string) => createHmac("sha256", key).update(id).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function cookieValue(header: string | null | undefined, name = COOKIE): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** The id in a signed cookie (`<id>.<hmac>`), when the current key signed it. */
function signedId(l: LoginFile, header: string | null | undefined, name: string): string | null {
  const [id, sig] = (cookieValue(header, name) ?? "").split(".");
  return id && sig && same(sig, sign(l.key, id)) ? id : null;
}

const live = (s: { createdAt: string } | undefined, now = Date.now()) => Boolean(s) && now - Date.parse(s!.createdAt) < DAYS * 86_400_000;

/** Whether the request's cookie is a signed-in device's. */
export function signedIn(cookieHeader: string | null | undefined): boolean {
  const l = readLogin();
  const id = l && signedId(l, cookieHeader, COOKIE);
  return Boolean(l && id && live(l.sessions[id]));
}

/** Whether the sign-in is set up here (without it, jin is not opened from another device at all). */
export const enrolled = () => Boolean(readLogin());

/**
 * Signed in (`cookie`), or waiting for a signed-in device's approval (`waiting`: the words both
 * show; `cookie` holds the request), or refused. `notice` is for your Mac (src/app/api/login/route.ts).
 */
export type Attempt =
  | { ok: true; cookie: string; waiting?: string; notice?: { kind: "request" | "recovery"; device: string; source: string } }
  | { ok: false; status: 401 | 403 | 429; error: string };

/** Longer than any password jin takes (apps/daemon/src/login.ts): not worth hashing. */
const PASSWORD_MAX = 1024;

/**
 * Whether this is the password (`scrypt:N:r:p:salt:hash`, as apps/daemon/src/login.ts makes it).
 * Off the main thread: about a tenth of a second each, which would otherwise stop the whole web
 * server (pages, live terminals) for anyone who keeps guessing.
 */
async function passwordIs(stored: string, given: string): Promise<boolean> {
  const [kind, N, r, p, salt, hash] = stored.split(":");
  if (kind !== "scrypt" || !salt || !hash || given.length > PASSWORD_MAX) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await new Promise<Buffer>((ok, fail) =>
    scrypt(given.normalize("NFKC"), Buffer.from(salt, "base64url"), want.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? fail(err) : ok(key))),
  );
  return timingSafeEqual(got, want);
}

const later = (until: number) => new Date(until).toLocaleTimeString();

/**
 * Sign a device in: the password, then a code (TOTP, or a recovery code, which then goes).
 * `source` is where the attempt came from (src/gate.ts: clientOf), for locking out a guesser alone.
 */
export async function attempt(given: { password: string; code: string; source: string }, agent: string): Promise<Attempt> {
  const before = check(readLogin(), given.source, Date.now());
  if ("ok" in before) return before;
  const right = await passwordIs(before.password, given.password);
  // Read again: other attempts and the daemon may have written while the password was checked.
  return settle(right, given, agent);
}

/** Why no attempt is checked now (not set up, no password, locked out), or the password to check. */
function check(l: LoginFile | null, source: string, now: number): Attempt | { password: string } {
  if (!l) return { ok: false, status: 403, error: "The sign-in is not set up: claim it first (at /claim)." };
  if (!l.password) return { ok: false, status: 403, error: "The sign-in has no password yet: claim it again (at /claim)." };
  const mine = l.sources?.[source];
  if (mine?.lockedUntil && mine.lockedUntil > now) return { ok: false, status: 429, error: `Too many wrong passwords from here: try again after ${later(mine.lockedUntil)}.` };
  if (l.lockedUntil && l.lockedUntil > now) return { ok: false, status: 429, error: `Too many wrong codes: try again after ${later(l.lockedUntil)}.` };
  return { password: l.password };
}

/** The rest of an attempt, on the sign-in as it is now: `right` is whether the password was. */
function settle(right: boolean, given: { password: string; code: string; source: string }, agent: string): Attempt {
  const now = Date.now();
  const l = readLogin();
  const first = check(l, given.source, now);
  if ("ok" in first) return first;
  if (!l || first.password !== l.password) return { ok: false, status: 401, error: "That password and code are not right." };
  const { source } = given;
  // The places that guessed recently; the rest are forgotten (and there are never many kept).
  const sources = Object.fromEntries(
    Object.entries(l.sources ?? {})
      .map(([k, v]) => [k, { failures: v.failures.filter((t) => now - t < WINDOW_MS), lockedUntil: v.lockedUntil && v.lockedUntil > now ? v.lockedUntil : undefined }] as const)
      .filter(([, v]) => v.failures.length || v.lockedUntil)
      .slice(-500),
  );
  const mine = sources[source];
  if (!right) {
    const failures = [...(mine?.failures ?? []), now];
    const locked = failures.length >= LOCK_AFTER;
    write({ ...l, sources: { ...sources, [source]: locked ? { failures: [], lockedUntil: now + LOCK_MS } : { failures } } });
    return { ok: false, status: locked ? 429 : 401, error: locked ? "Too many wrong passwords: sign-in from here is locked for 15 minutes." : "That password and code are not right." };
  }
  const code = given.code.trim().toLowerCase().replace(/\s+/g, "");
  let ok = false;
  let byRecovery = false;
  let next: LoginFile = { ...l, sources };
  if (/^\d{6}$/.test(code)) {
    const step = Math.floor(now / 1000 / STEP);
    for (const s of [step - 1, step, step + 1]) {
      if (s > (l.lastStep ?? -1) && same(totp(l.secret, s), code)) {
        ok = true;
        next.lastStep = s;
        break;
      }
    }
  } else {
    const hash = createHash("sha256").update(code).digest("hex");
    if (l.recovery.includes(hash)) {
      ok = true;
      byRecovery = true;
      next.recovery = l.recovery.filter((h) => h !== hash);
    }
  }
  if (!ok) {
    const failures = [...(l.failures ?? []).filter((t) => now - t < WINDOW_MS), now];
    next = failures.length >= LOCK_AFTER ? { ...next, failures: [], lockedUntil: now + LOCK_MS } : { ...next, failures };
    write(next);
    const locked = Boolean(next.lockedUntil && next.lockedUntil > now);
    // The same answer as a wrong password: a guesser learns nothing from which one was wrong.
    return { ok: false, status: locked ? 429 : 401, error: locked ? "Too many wrong codes: sign-in is locked for 15 minutes." : "That password and code are not right." };
  }
  const { [source]: _cleared, ...others } = sources;
  next = { ...next, sources: others, failures: [], lockedUntil: undefined };
  const device = agent.slice(0, 120);
  // Another device is signed in: it approves this one first.
  if (!byRecovery && Object.values(l.sessions).some((s) => live(s, now))) {
    const id = randomBytes(18).toString("base64url");
    const words = twoWords();
    write({ ...next, requests: { ...waitingNow(l, now), [id]: { at: now, agent: device, source, words, state: "waiting" } } });
    return { ok: true, waiting: words, cookie: `${WAITING}=${id}.${sign(l.key, id)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${REQUEST_MS / 1000}`, notice: { kind: "request", device: describe(device), source } };
  }
  const [cookie, sessions] = session(l, device, now);
  write({ ...next, sessions });
  return { ok: true, cookie, ...(byRecovery ? { notice: { kind: "recovery" as const, device: describe(device), source } } : {}) };
}

/** What a waiting device and the one that approves it both show (a sign-in, or a claim: src/app/api/claim). */
export const twoWords = () => `${WORDS[randomInt(WORDS.length)]} ${WORDS[randomInt(WORDS.length)]}`;

/** A new session for a device: its cookie, and the sessions with it. */
function session(l: LoginFile, agent: string, now: number): [string, LoginFile["sessions"]] {
  const id = randomBytes(18).toString("base64url");
  const at = new Date(now).toISOString();
  return [`${COOKIE}=${id}.${sign(l.key, id)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86_400}`, { ...l.sessions, [id]: { createdAt: at, seenAt: at, agent } }];
}

/** The requests not yet expired (the rest are forgotten; there are never many). */
function waitingNow(l: LoginFile, now: number): Record<string, SignInRequest> {
  return Object.fromEntries(Object.entries(l.requests ?? {}).filter(([, r]) => now - r.at < REQUEST_MS).slice(-20));
}

const clearWaiting = `${WAITING}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

/**
 * Where this device's request stands (the sign-in page asks every few seconds). Approved: it is
 * signed in now (`cookies` set its session and clear the request), and the request goes.
 */
export function waitingFor(cookieHeader: string | null | undefined): { state: "waiting" | "denied" | "gone" } | { state: "approved"; cookies: string[] } {
  const now = Date.now();
  const l = readLogin();
  const id = l && signedId(l, cookieHeader, WAITING);
  const r = id ? waitingNow(l!, now)[id] : undefined;
  if (!l || !id || !r) return { state: "gone" };
  if (r.state === "waiting") return { state: "waiting" };
  const { [id]: _done, ...rest } = waitingNow(l, now);
  if (r.state === "denied") {
    write({ ...l, requests: rest });
    return { state: "denied" };
  }
  const [cookie, sessions] = session(l, r.agent, now);
  write({ ...l, sessions, requests: rest });
  return { state: "approved", cookies: [cookie, clearWaiting] };
}

/** The sign-ins waiting for approval, for a signed-in device to see (none for anyone else). */
export function requestsFor(cookieHeader: string | null | undefined): { id: string; at: number; device: string; source: string; words: string }[] {
  const l = readLogin();
  if (!l || !signedIn(cookieHeader)) return [];
  return Object.entries(waitingNow(l, Date.now()))
    .filter(([, r]) => r.state === "waiting")
    .map(([id, r]) => ({ id, at: r.at, device: describe(r.agent), source: r.source, words: r.words }));
}

/** A browser's user agent, as a person names it ("Safari on iPhone"). */
export function describe(agent: string): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\/|FxiOS/.test(agent) ? "Firefox" : /Chrome\/|CriOS/.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const os = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android" : /Mac OS X|Macintosh/.test(agent) ? "a Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : null;
  return os ? `${browser} on ${os}` : browser;
}

/** A signed-in device approves or denies a waiting sign-in; false when it is not one, or the request is gone. */
export function decide(cookieHeader: string | null | undefined, id: string, approve: boolean): boolean {
  const l = readLogin();
  if (!l || !signedIn(cookieHeader)) return false;
  const requests = waitingNow(l, Date.now());
  if (requests[id]?.state !== "waiting") return false;
  write({ ...l, requests: { ...requests, [id]: { ...requests[id]!, state: approve ? "approved" : "denied" } } });
  return true;
}

/** Sign this device out (its session goes); the cookie that clears it. */
export function signOut(cookieHeader: string | null | undefined): string {
  const l = readLogin();
  const id = cookieValue(cookieHeader)?.split(".")[0];
  if (l && id && l.sessions[id]) {
    const { [id]: _gone, ...rest } = l.sessions;
    write({ ...l, sessions: rest });
  }
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/** The waiting device gives up (it signs in another way): its request goes. */
export function giveUp(cookieHeader: string | null | undefined): string {
  const l = readLogin();
  const id = l && signedId(l, cookieHeader, WAITING);
  if (l && id && l.requests?.[id]) {
    const { [id]: _gone, ...rest } = l.requests;
    write({ ...l, requests: rest });
  }
  return clearWaiting;
}
