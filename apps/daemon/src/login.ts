/**
 * The sign-in for jin reached from another device (the web server on a machine behind a proxy,
 * e.g. the phone at <vm>.exe.xyz, or the home at an address of yours): a password and a TOTP code
 * (RFC 6238) from your authenticator, or a recovery code in place of the code. Kept in $JIN_HOME/login.json (mode 0600) on the machine whose web server is reached; the
 * web server checks codes and keeps the signed-in devices there (apps/web/src/lib/login.ts). This
 * side sets it up, sets the password, says whether it is, signs devices out, and turns it off.
 *
 * Claiming it (the password, the authenticator) is done on the web server's own claim page, which
 * answers only on localhost (reached from your Mac through a forwarded port), with a one-time link
 * that only this daemon's API hands out (to jin on your Mac, over its tunnel). Nobody who reaches
 * the public address can claim it, nor anyone signed in there. Turning it off is asked only
 * through jin's own pages on loopback.
 */
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { body, HttpError, json, type Router } from "./http";

export interface LoginFile {
  /** The TOTP secret, base32 (what the authenticator holds). */
  secret: string;
  enrolledAt: string;
  /** The password, as `scrypt:N:r:p:salt:hash` (base64url); without one no device signs in. */
  password?: string;
  /** Recovery codes, as sha256 hex: each works once. */
  recovery: string[];
  /** What signs the session cookies (a new one signs every device out). */
  key: string;
  /** Signed-in devices, by session id. */
  sessions: Record<string, { createdAt: string; seenAt: string; agent: string }>;
  /** Sign-ins waiting for a signed-in device's approval (the web server keeps these: apps/web/src/lib/login.ts). */
  requests?: Record<string, unknown>;
  /** The last TOTP step used (a code works once). */
  lastStep?: number;
  /** Wrong codes after the right password (epoch ms), and the lockout they bring, for every device: only someone with the password gets that far. */
  failures?: number[];
  lockedUntil?: number;
  /** Wrong passwords, by where they came from: only that place is locked out, so nobody locks you out by guessing. */
  sources?: Record<string, { failures: number[]; lockedUntil?: number }>;
}

/** A password is at least this long, and at most (the web server does not hash longer ones). */
export const PASSWORD_MIN = 12;
const PASSWORD_MAX = 1024;
/** scrypt's cost: about 32 MB and a tenth of a second for each try. The web server checks with the same. */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize("NFKC"), salt, 32, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64url"), hash.toString("base64url")].join(":");
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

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

/** The 6-digit code for a 30-second step (RFC 6238, SHA-1), as the web server checks it too. */
export function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", unbase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1]! & 15;
  const n = ((mac[at]! & 127) << 24) | (mac[at + 1]! << 16) | (mac[at + 2]! << 8) | mac[at + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const file = (home: string) => join(home, "login.json");
const claimFile = (home: string) => join(home, "login-claim.json");

/** A claim under way: the one-time link's hash, and what is being set up until a code confirms it. */
interface Claim {
  token: string;
  expires: number;
  pending?: { secret: string; recovery: string[]; password: string; wrong: number };
}
/** How long a claim link works. */
const CLAIM_MS = 15 * 60_000;

/** A new one-time link to claim the sign-in (any earlier one stops working). */
export function issueClaim(home: string): string {
  const token = randomBytes(24).toString("base64url");
  saveClaim(home, { token: sha256(token), expires: Date.now() + CLAIM_MS });
  return token;
}

/** The claim this link is for, or why not. */
function claimFor(home: string, token: unknown): Claim {
  let c: Claim | null = null;
  try {
    c = existsSync(claimFile(home)) ? (JSON.parse(readFileSync(claimFile(home), "utf8")) as Claim) : null;
  } catch {
    c = null;
  }
  const given = Buffer.from(sha256(typeof token === "string" ? token : ""));
  const want = Buffer.from(c?.token ?? "");
  if (!c || c.expires < Date.now() || want.length !== given.length || !timingSafeEqual(given, want))
    throw new HttpError(403, "This link is used or has expired: open it again from jin on your Mac (Machines → the home → Sign-in).");
  return c;
}
/** Whether a claim link is out and unused (it has not expired nor been used). */
function claimOpen(home: string): boolean {
  try {
    return existsSync(claimFile(home)) && (JSON.parse(readFileSync(claimFile(home), "utf8")) as Claim).expires > Date.now();
  } catch {
    return false;
  }
}
/** Written whole (a reader never sees half of it), readable only by you. */
function saveClaim(home: string, c: Claim) {
  const tmp = `${claimFile(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
  renameSync(tmp, claimFile(home));
}
const endClaim = (home: string) => rmSync(claimFile(home), { force: true });
const checkPassword = (password: unknown): string => {
  if (typeof password !== "string" || [...password].length < PASSWORD_MIN) throw new HttpError(400, `a password has at least ${PASSWORD_MIN} characters`);
  if (password.length > PASSWORD_MAX) throw new HttpError(400, `a password has at most ${PASSWORD_MAX} characters`);
  return password;
};

export function readLogin(home: string): LoginFile | null {
  try {
    return existsSync(file(home)) ? (JSON.parse(readFileSync(file(home), "utf8")) as LoginFile) : null;
  } catch {
    return null;
  }
}

/** Written whole, then moved into place (the web server reads and writes it too). */
export function writeLogin(home: string, l: LoginFile) {
  const tmp = `${file(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(l, null, 2), { mode: 0o600 });
  renameSync(tmp, file(home));
}

/** A new authenticator key and recovery codes (shown once; kept only as hashes). */
function newSecrets(label: string): { secret: string; uri: string; recovery: string[] } {
  const secret = base32(randomBytes(20));
  const recovery = Array.from({ length: 8 }, () => {
    const c = base32(randomBytes(10)).slice(0, 12).toLowerCase();
    return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
  });
  const name = encodeURIComponent(`jin (${label})`);
  return { secret, uri: `otpauth://totp/${name}?secret=${secret}&issuer=jin&algorithm=SHA1&digits=6&period=30`, recovery };
}

/** What your Mac hears of a sign-in (the web server tells it here): someone waits for approval, or used a recovery code. */
export interface SignInNotice {
  key: string;
  title: string;
  body: string;
  path: string;
}

export function loginRoutes(router: Router, home: string, label: () => string, notify: (n: SignInNotice) => void = () => {}) {
  router
    .on("GET", "/api/login", () => {
      const l = readLogin(home);
      return json({
        enrolled: Boolean(l),
        hasPassword: Boolean(l?.password),
        claimOpen: claimOpen(home),
        enrolledAt: l?.enrolledAt ?? null,
        recoveryLeft: l?.recovery.length ?? 0,
        lockedUntil: l?.lockedUntil && l.lockedUntil > Date.now() ? new Date(l.lockedUntil).toISOString() : null,
        devices: l ? Object.entries(l.sessions).map(([id, s]) => ({ id: id.slice(0, 6), ...s })) : [],
      });
    })
    // Claiming, step by step (the web server's claim page, on localhost, passes the link's token on).
    // A one-time link, for jin on your Mac (over its tunnel); it reaches a browser only through localhost.
    .on("POST", "/api/login/claim", () => json({ token: issueClaim(home) }))
    .on("POST", "/api/login/claim/status", async (req) => {
      claimFor(home, (await body<{ token?: string }>(req)).token);
      const l = readLogin(home);
      return json({ enrolled: Boolean(l), hasPassword: Boolean(l?.password), label: label() });
    })
    // A password and a new authenticator: shown here, kept only once a code from it confirms it.
    .on("POST", "/api/login/claim/start", async (req) => {
      const b = await body<{ token?: string; password?: string }>(req);
      const c = claimFor(home, b.token);
      const password = checkPassword(b.password);
      const n = newSecrets(label());
      saveClaim(home, { ...c, pending: { secret: n.secret, recovery: n.recovery.map(sha256), password: hashPassword(password), wrong: 0 } });
      return json(n);
    })
    // A code from the new authenticator: it is the sign-in now (every device signs in again), and the link is used.
    .on("POST", "/api/login/claim/finish", async (req) => {
      const b = await body<{ token?: string; code?: string }>(req);
      const c = claimFor(home, b.token);
      if (!c.pending) throw new HttpError(409, "set the password and scan the code first");
      const step = Math.floor(Date.now() / 30_000);
      const code = String(b.code ?? "").replace(/\s+/g, "");
      const hit = [step - 1, step, step + 1].find((st) => totp(c.pending!.secret, st) === code);
      if (hit === undefined) {
        // Five wrong codes and this link is spent: a fresh one comes from your Mac.
        if (c.pending.wrong + 1 >= 5) endClaim(home);
        else saveClaim(home, { ...c, pending: { ...c.pending, wrong: c.pending.wrong + 1 } });
        throw new HttpError(401, "That code is not right: check the authenticator, and type the code it shows now.");
      }
      const { secret, recovery, password } = c.pending;
      writeLogin(home, { secret, password, recovery, enrolledAt: new Date().toISOString(), key: randomBytes(32).toString("base64url"), sessions: {}, lastStep: hit });
      endClaim(home);
      return json({ ok: true });
    })
    // A new password only (every device signs in again with it); the link is used.
    .on("POST", "/api/login/claim/password", async (req) => {
      const b = await body<{ token?: string; password?: string }>(req);
      claimFor(home, b.token);
      const l = readLogin(home);
      if (!l) throw new HttpError(409, "the sign-in is not set up yet: set it up first");
      writeLogin(home, { ...l, password: hashPassword(checkPassword(b.password)), key: randomBytes(32).toString("base64url"), sessions: {}, sources: {} });
      endClaim(home);
      return json({ ok: true });
    })
    // From the web server: a sign-in waits for a signed-in device's approval, or a recovery code was used.
    // Kept for jin on your Mac to show (the home has no screen); the text is built here, from plain fields.
    .on("POST", "/api/login/notice", async (req) => {
      const b = await body<{ kind?: string; device?: string; source?: string }>(req);
      const device = String(b.device ?? "A browser").slice(0, 60);
      const from = String(b.source ?? "").slice(0, 60);
      const where = from ? `${device}, from ${from}` : device;
      if (b.kind === "request") notify({ key: `login:${Date.now()}`, title: "Sign-in waiting for approval", body: `${where} wants to sign in to jin on ${label()}. Approve or deny it on a device that is signed in there.`, path: "/machines" });
      else if (b.kind === "recovery") notify({ key: `login:${Date.now()}`, title: "Signed in with a recovery code", body: `${where} signed in to jin on ${label()} with a recovery code. If this was not you, sign every device out and claim the sign-in again.`, path: "/machines" });
      else throw new HttpError(400, "kind is request or recovery");
      return json({ ok: true });
    })
    // One device signs in again (the id is the start of its session's, as the list shows it).
    .on("DELETE", "/api/login/sessions/:id", (_req, p) => {
      const l = readLogin(home);
      const ids = Object.keys(l?.sessions ?? {}).filter((id) => id.slice(0, 6) === p.id);
      if (!l || ids.length !== 1) throw new HttpError(404, "no such device");
      const { [ids[0]!]: _gone, ...rest } = l.sessions;
      writeLogin(home, { ...l, sessions: rest });
      return json({ ok: true });
    })
    // Every device signs in again (a new key: no cookie made before it is good).
    .on("POST", "/api/login/sign-out-everywhere", () => {
      const l = readLogin(home);
      if (!l) throw new HttpError(404, "the sign-in is not set up");
      writeLogin(home, { ...l, key: randomBytes(32).toString("base64url"), sessions: {} });
      return json({ ok: true });
    })
    .on("DELETE", "/api/login", async (req) => {
      await body<Record<string, never>>(req).catch(() => ({}));
      rmSync(file(home), { force: true });
      return json({ enrolled: false });
    });
}
