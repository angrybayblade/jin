/**
 * The sign-in for jin reached from another device (not 127.0.0.1): a TOTP code from your
 * authenticator, or a recovery code, then a session cookie for that device. The pages
 * (src/proxy.ts), the live-connection relay (server.ts) and the sign-in route share this.
 * Set up from jin on your Mac (the daemon writes $JIN_HOME/login.json: apps/daemon/src/login.ts);
 * here codes are checked and devices signed in. No dependencies beyond Node's own.
 *
 * - A code is good for the current 30-second step and the one either side, and only once.
 * - Five failures in ten minutes lock the sign-in for fifteen.
 * - The cookie is the session id and its HMAC (HttpOnly, Secure, SameSite=Strict, 30 days);
 *   a session is good while it is listed in the file and the key that signed it is current.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface LoginFile {
  secret: string;
  enrolledAt: string;
  recovery: string[];
  key: string;
  sessions: Record<string, { createdAt: string; seenAt: string; agent: string }>;
  lastStep?: number;
  failures?: number[];
  lockedUntil?: number;
}

export const COOKIE = "jin_session";
const DAYS = 30;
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

function cookieValue(header: string | null | undefined): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

/** Whether the request's cookie is a signed-in device's. */
export function signedIn(cookieHeader: string | null | undefined): boolean {
  const l = readLogin();
  const v = cookieValue(cookieHeader);
  if (!l || !v) return false;
  const [id, sig] = v.split(".");
  if (!id || !sig || !same(sig, sign(l.key, id))) return false;
  const s = l.sessions[id];
  return Boolean(s) && Date.now() - Date.parse(s!.createdAt) < DAYS * 86_400_000;
}

/** Whether the sign-in is set up here (without it, jin is not opened from another device at all). */
export const enrolled = () => Boolean(readLogin());

export type Attempt = { ok: true; cookie: string } | { ok: false; status: 401 | 403 | 429; error: string };

/** Check a code (TOTP, or a recovery code, which then goes); on success sign this device in. */
export function attempt(code: string, agent: string): Attempt {
  const l = readLogin();
  if (!l) return { ok: false, status: 403, error: "The sign-in is not set up: set it up from jin on your Mac (Machines → the home → Sign-in)." };
  const now = Date.now();
  if (l.lockedUntil && l.lockedUntil > now) return { ok: false, status: 429, error: `Too many wrong codes: try again after ${new Date(l.lockedUntil).toLocaleTimeString()}.` };
  const given = code.trim().toLowerCase().replace(/\s+/g, "");
  let ok = false;
  let next: LoginFile = { ...l };
  if (/^\d{6}$/.test(given)) {
    const step = Math.floor(now / 1000 / STEP);
    for (const s of [step - 1, step, step + 1]) {
      if (s > (l.lastStep ?? -1) && same(totp(l.secret, s), given)) {
        ok = true;
        next.lastStep = s;
        break;
      }
    }
  } else {
    const hash = createHash("sha256").update(given).digest("hex");
    if (l.recovery.includes(hash)) {
      ok = true;
      next.recovery = l.recovery.filter((h) => h !== hash);
    }
  }
  if (!ok) {
    const failures = [...(l.failures ?? []).filter((t) => now - t < WINDOW_MS), now];
    next = failures.length >= LOCK_AFTER ? { ...next, failures: [], lockedUntil: now + LOCK_MS } : { ...next, failures };
    write(next);
    return { ok: false, status: next.lockedUntil && next.lockedUntil > now ? 429 : 401, error: next.lockedUntil && next.lockedUntil > now ? "Too many wrong codes: sign-in is locked for 15 minutes." : "That code is not right (or was used already)." };
  }
  const id = randomBytes(18).toString("base64url");
  const at = new Date(now).toISOString();
  write({ ...next, failures: [], lockedUntil: undefined, sessions: { ...l.sessions, [id]: { createdAt: at, seenAt: at, agent: agent.slice(0, 120) } } });
  return { ok: true, cookie: `${COOKIE}=${id}.${sign(l.key, id)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86_400}` };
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
