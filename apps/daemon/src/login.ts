/**
 * The sign-in for jin reached from another device (the web server on a machine behind a proxy,
 * e.g. the phone at <vm>.exe.xyz): a TOTP code (RFC 6238) from your authenticator, and recovery
 * codes. Kept in $JIN_HOME/login.json (mode 0600) on the machine whose web server is reached; the
 * web server checks codes and keeps the signed-in devices there (apps/web/src/lib/login.ts). This
 * side sets it up, says whether it is, signs every device out, and turns it off.
 *
 * Setting it up and turning it off are asked only through this jin's own pages on loopback (the
 * web server's actions refuse them from a remote page), so whoever is signed in from elsewhere
 * cannot enrol their own authenticator.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { body, HttpError, json, type Router } from "./http";

export interface LoginFile {
  /** The TOTP secret, base32 (what the authenticator holds). */
  secret: string;
  enrolledAt: string;
  /** Recovery codes, as sha256 hex: each works once. */
  recovery: string[];
  /** What signs the session cookies (a new one signs every device out). */
  key: string;
  /** Signed-in devices, by session id. */
  sessions: Record<string, { createdAt: string; seenAt: string; agent: string }>;
  /** The last TOTP step used (a code works once). */
  lastStep?: number;
  /** Failed attempts (epoch ms) and a lockout until (epoch ms). */
  failures?: number[];
  lockedUntil?: number;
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

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const file = (home: string) => join(home, "login.json");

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

/** Set it up (or again: a new secret, new recovery codes, every device signed out). The secret and codes are shown once. */
export function enrol(home: string, label: string): { secret: string; uri: string; recovery: string[] } {
  const secret = base32(randomBytes(20));
  const recovery = Array.from({ length: 8 }, () => {
    const c = base32(randomBytes(10)).slice(0, 12).toLowerCase();
    return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
  });
  writeLogin(home, { secret, enrolledAt: new Date().toISOString(), recovery: recovery.map(sha256), key: randomBytes(32).toString("base64url"), sessions: {} });
  const name = encodeURIComponent(`jin (${label})`);
  return { secret, uri: `otpauth://totp/${name}?secret=${secret}&issuer=jin&algorithm=SHA1&digits=6&period=30`, recovery };
}

export function loginRoutes(router: Router, home: string, label: () => string) {
  router
    .on("GET", "/api/login", () => {
      const l = readLogin(home);
      return json({
        enrolled: Boolean(l),
        enrolledAt: l?.enrolledAt ?? null,
        recoveryLeft: l?.recovery.length ?? 0,
        lockedUntil: l?.lockedUntil && l.lockedUntil > Date.now() ? new Date(l.lockedUntil).toISOString() : null,
        devices: l ? Object.entries(l.sessions).map(([id, s]) => ({ id: id.slice(0, 6), ...s })) : [],
      });
    })
    .on("POST", "/api/login/enrol", () => json(enrol(home, label())))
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
