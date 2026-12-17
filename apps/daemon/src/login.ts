/**
 * The sign-in for jin reached from another device (the web server on a machine behind a proxy,
 * e.g. the phone at <vm>.exe.xyz, or the home at an address of yours): a password and a TOTP code
 * (RFC 6238) from your authenticator, or a recovery code in place of the code. Kept in $JIN_HOME/login.json (mode 0600) on the machine whose web server is reached; the
 * web server checks codes and keeps the signed-in devices there (apps/web/src/lib/login.ts). This
 * side sets it up, sets the password, says whether it is, signs devices out, and turns it off.
 *
 * Claiming it (the password, the authenticator) is done on the web server's claim page, at its
 * public address: a browser asks, jin on your Mac approves (both show the same two words), and
 * only then does that browser set them. Approving, and turning it off, are asked only through
 * jin's own pages on loopback.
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
  /** Sign-ins waiting for approval (the web server makes these: apps/web/src/lib/login.ts); jin on your Mac decides them too. */
  requests?: Record<string, SignInRequest>;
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

/**
 * A claim: a browser at the public address asks to set up the sign-in (or to change it), and jin
 * on your Mac approves or denies it, comparing the two words both show. Approved, the browser
 * sets the password and the authenticator; the token it holds is kept here only as a hash.
 */
interface Claim {
  token: string;
  at: number;
  device: string;
  source: string;
  words: string;
  state: "waiting" | "approved" | "denied";
  pending?: { secret: string; recovery: string[]; password: string; wrong: number };
}
/** How long a claim lasts, from the request to the last step. */
const CLAIM_MS = 15 * 60_000;
/** At most this many wait at once: anyone at the address can ask, and each one tells your Mac. */
const CLAIMS_WAITING = 5;

/** The claims not yet expired, by id (an older file, or a broken one, holds none). */
function readClaims(home: string, now = Date.now()): Record<string, Claim> {
  try {
    const all = (JSON.parse(readFileSync(claimFile(home), "utf8")) as { claims?: Record<string, Claim> }).claims ?? {};
    return Object.fromEntries(Object.entries(all).filter(([, c]) => now - c.at < CLAIM_MS));
  } catch {
    return {};
  }
}
/** Written whole (a reader never sees half of it), readable only by you. */
function saveClaims(home: string, claims: Record<string, Claim>) {
  const tmp = `${claimFile(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ claims }), { mode: 0o600 });
  renameSync(tmp, claimFile(home));
}

/** The claim this token is for, or why not. */
function claimFor(home: string, token: unknown): [string, Claim] {
  const given = Buffer.from(sha256(typeof token === "string" ? token : ""));
  const hit = Object.entries(readClaims(home)).find(([, c]) => c.token.length === given.length && timingSafeEqual(given, Buffer.from(c.token)));
  if (!hit) throw new HttpError(403, "This claim is done or has expired: ask again.");
  return hit;
}
/** The claim, approved: only then are the password and the authenticator set. */
function approvedFor(home: string, token: unknown): [string, Claim] {
  const [id, c] = claimFor(home, token);
  if (c.state !== "approved") throw new HttpError(403, c.state === "denied" ? "This claim was denied." : "This claim waits for jin on your Mac to approve it.");
  return [id, c];
}
const endClaims = (home: string) => rmSync(claimFile(home), { force: true });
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

/** A sign-in waiting for approval, as the web server keeps it. */
interface SignInRequest {
  at: number;
  agent: string;
  source: string;
  words: string;
  state: "waiting" | "approved" | "denied";
}
/** How long a sign-in waits for approval (as the web server has it). */
const REQUEST_MS = 5 * 60_000;
/** The sign-ins still waiting, by id. */
const waitingSignIns = (l: LoginFile | null, now = Date.now()) => Object.entries(l?.requests ?? {}).filter(([, r]) => r.state === "waiting" && now - r.at < REQUEST_MS);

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
        // Sign-ins waiting for approval: a signed-in device decides them, or jin on your Mac.
        requests: waitingSignIns(l).map(([id, r]) => ({ id, at: new Date(r.at).toISOString(), agent: r.agent, source: r.source, words: r.words })),
        // Claims waiting for jin on your Mac to approve them.
        claims: Object.entries(readClaims(home))
          .filter(([, c]) => c.state === "waiting")
          .map(([id, c]) => ({ id, at: new Date(c.at).toISOString(), device: c.device, source: c.source, words: c.words })),
        enrolledAt: l?.enrolledAt ?? null,
        recoveryLeft: l?.recovery.length ?? 0,
        lockedUntil: l?.lockedUntil && l.lockedUntil > Date.now() ? new Date(l.lockedUntil).toISOString() : null,
        devices: l ? Object.entries(l.sessions).map(([id, s]) => ({ id: id.slice(0, 6), ...s })) : [],
      });
    })
    // Claiming, from the claim page at the public address (the web server passes these on). A
    // browser asks first (`device`, `source` and `words` from the web server); it holds the token.
    .on("POST", "/api/login/claim", async (req) => {
      const b = await body<{ device?: string; source?: string; words?: string }>(req);
      const now = Date.now();
      const claims = readClaims(home, now);
      if (Object.values(claims).filter((c) => c.state === "waiting").length >= CLAIMS_WAITING) throw new HttpError(429, "Too many claims are waiting: try again in a few minutes.");
      const token = randomBytes(24).toString("base64url");
      const id = randomBytes(6).toString("base64url");
      const device = String(b.device ?? "A browser").slice(0, 60);
      const source = String(b.source ?? "").slice(0, 60);
      const words = String(b.words ?? "").slice(0, 40);
      saveClaims(home, { ...claims, [id]: { token: sha256(token), at: now, device, source, words, state: "waiting" } });
      notify({ key: `claim:${id}`, title: "Claim waiting for approval", body: `${source ? `${device}, from ${source}` : device} asks to set up the sign-in for jin on ${label()}. Approve or deny it in jin on your Mac: Machines → ${label()} → Sign-in.`, path: "/machines" });
      return json({ token, words });
    })
    // jin on your Mac decides (the web server lets only its own pages on loopback ask this: decideClaim).
    .on("POST", "/api/login/claim/decide", async (req) => {
      const b = await body<{ id?: string; approve?: boolean }>(req);
      const claims = readClaims(home);
      const c = claims[String(b.id ?? "")];
      if (c?.state !== "waiting") throw new HttpError(409, "That claim is decided or has expired.");
      saveClaims(home, { ...claims, [b.id!]: { ...c, state: b.approve === true ? "approved" : "denied" } });
      return json({ ok: true });
    })
    // jin on your Mac approves or denies a waiting sign-in (only its own pages on loopback ask this: decideSignIn).
    .on("POST", "/api/login/requests/:id", async (req, p) => {
      const b = await body<{ approve?: boolean }>(req);
      const l = readLogin(home);
      const r = waitingSignIns(l).find(([id]) => id === p.id)?.[1];
      if (!l || !r) throw new HttpError(409, "That sign-in is no longer waiting.");
      writeLogin(home, { ...l, requests: { ...l.requests, [p.id!]: { ...r, state: b.approve === true ? "approved" : "denied" } } });
      return json({ ok: true });
    })
    // Where a claim stands (the claim page asks every few seconds while it waits).
    .on("POST", "/api/login/claim/status", async (req) => {
      const [, c] = claimFor(home, (await body<{ token?: string }>(req)).token);
      const l = readLogin(home);
      return json({ state: c.state, words: c.words, enrolled: Boolean(l), hasPassword: Boolean(l?.password), label: label() });
    })
    // A password and a new authenticator: shown here, kept only once a code from it confirms it.
    .on("POST", "/api/login/claim/start", async (req) => {
      const b = await body<{ token?: string; password?: string }>(req);
      const [id, c] = approvedFor(home, b.token);
      const password = checkPassword(b.password);
      const n = newSecrets(label());
      saveClaims(home, { ...readClaims(home), [id]: { ...c, pending: { secret: n.secret, recovery: n.recovery.map(sha256), password: hashPassword(password), wrong: 0 } } });
      return json(n);
    })
    // A code from the new authenticator: it is the sign-in now (every device signs in again), and the claim is done (any other with it).
    .on("POST", "/api/login/claim/finish", async (req) => {
      const b = await body<{ token?: string; code?: string }>(req);
      const [id, c] = approvedFor(home, b.token);
      if (!c.pending) throw new HttpError(409, "set the password and scan the code first");
      const step = Math.floor(Date.now() / 30_000);
      const code = String(b.code ?? "").replace(/\s+/g, "");
      const hit = [step - 1, step, step + 1].find((st) => totp(c.pending!.secret, st) === code);
      if (hit === undefined) {
        // Five wrong codes and this claim is spent: ask again.
        const { [id]: _spent, ...others } = readClaims(home);
        saveClaims(home, c.pending.wrong + 1 >= 5 ? others : { ...others, [id]: { ...c, pending: { ...c.pending, wrong: c.pending.wrong + 1 } } });
        throw new HttpError(401, "That code is not right: check the authenticator, and type the code it shows now.");
      }
      const { secret, recovery, password } = c.pending;
      writeLogin(home, { secret, password, recovery, enrolledAt: new Date().toISOString(), key: randomBytes(32).toString("base64url"), sessions: {}, lastStep: hit });
      endClaims(home);
      return json({ ok: true });
    })
    // A new password only (every device signs in again with it); the claim is done.
    .on("POST", "/api/login/claim/password", async (req) => {
      const b = await body<{ token?: string; password?: string }>(req);
      approvedFor(home, b.token);
      const l = readLogin(home);
      if (!l) throw new HttpError(409, "the sign-in is not set up yet: set it up first");
      writeLogin(home, { ...l, password: hashPassword(checkPassword(b.password)), key: randomBytes(32).toString("base64url"), sessions: {}, sources: {} });
      endClaims(home);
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
