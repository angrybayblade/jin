/**
 * Web Push: notifications on your phone, to jin added to its Home Screen (iOS 16.4+), or any
 * browser that subscribed. The phone subscribes through jin's web app (a service worker,
 * apps/web/public/sw.js); the daemon it talks to (the home, or a Mac without one) keeps the
 * subscription here and sends each notice to it.
 *
 * - Each push is encrypted to the device (RFC 8291, aes128gcm): the push service (Apple's,
 *   Google's, Mozilla's) carries it without reading it.
 * - The daemon signs each request with its own key pair (VAPID, RFC 8292), made on first use.
 * - node:crypto only, no package: remote machines get apps/daemon alone.
 *
 * Kept in $JIN_HOME/push.json (0600: the private key sends to these devices); it moves with the
 * home (home-move.ts HOME_FILES).
 */
import { createCipheriv, createECDH, createHash, createHmac, createPrivateKey, randomBytes, sign, type ECDH } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();

export interface Vapid {
  /** The uncompressed P-256 public key (65 bytes), base64url: what the browser subscribes with. */
  publicKey: string;
  /** The private scalar (32 bytes), base64url. */
  privateKey: string;
}

export interface PushDevice {
  endpoint: string;
  /** The device's P-256 public key and auth secret (PushSubscription.keys), base64url. */
  p256dh: string;
  auth: string;
  /** The address it subscribed from (https://…): the VAPID subject, so the push service can tell whose pushes these are. */
  origin: string;
  label: string;
  since: string;
}

export function newVapid(): Vapid {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { publicKey: b64u(e.getPublicKey()), privateKey: b64u(e.getPrivateKey()) };
}

/** Record size: one record, so it caps the payload (less 17 bytes: the delimiter and the tag). */
const RS = 4096;

/**
 * Encrypt a payload to a device (RFC 8291, one aes128gcm record). `salt` and `local` are
 * parameters for tests only.
 */
export function encrypt(payload: Uint8Array, p256dh: string, auth: string, salt: Buffer = randomBytes(16), local: ECDH = fresh()): Buffer {
  if (payload.length > RS - 17) throw new Error("payload too large for one record");
  const ua = unb64u(p256dh);
  const asPub = local.getPublicKey();
  const shared = local.computeSecret(ua);
  // HKDF (SHA-256), each expand one block: the key, then the content key and nonce.
  const ikm = hmac(hmac(unb64u(auth), shared), Buffer.concat([Buffer.from("WebPush: info\0"), ua, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const sealed = Buffer.concat([c.update(Buffer.concat([payload, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  // The header: salt, record size, the key's length and the key.
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(RS, 16);
  head[20] = asPub.length;
  return Buffer.concat([head, asPub, sealed]);
}

function fresh(): ECDH {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return e;
}

/** The Authorization header for a push service (VAPID): an ES256 JWT for its origin, good for 12 hours. */
export function vapidAuth(endpoint: string, v: Vapid, subject: string, now = Date.now()): string {
  const enc = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const pub = unb64u(v.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: v.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const sig = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}

/**
 * The push services a subscription may point at. The daemon posts to the endpoint, so it must
 * be one of these, never an address someone chose.
 */
const SERVICES = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

/** Why a subscription is refused, or null when it is fine. */
export function invalid(d: { endpoint?: unknown; p256dh?: unknown; auth?: unknown; origin?: unknown }): string | null {
  let url: URL;
  try {
    url = new URL(String(d.endpoint));
  } catch {
    return "the endpoint is not an address";
  }
  if (url.protocol !== "https:" || !SERVICES.some((s) => s.test(url.hostname))) return "the endpoint is not a known push service";
  if (typeof d.p256dh !== "string" || unb64u(d.p256dh).length !== 65) return "the device key is not a P-256 public key";
  if (typeof d.auth !== "string" || unb64u(d.auth).length !== 16) return "the auth secret is not 16 bytes";
  if (typeof d.origin !== "string" || !/^https?:\/\/[^/]+$/.test(d.origin)) return "the origin is not an address";
  return null;
}

/** A device's id: a hash of its endpoint (the endpoint itself is a capability; it stays here). */
export const deviceId = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 16);

/** What a notification on the phone shows, and where a tap goes. */
export interface PushMessage {
  title: string;
  body: string;
  /** The same tag replaces the earlier notification. */
  tag: string;
  /** A path in jin, or an https address elsewhere. */
  url: string;
}

const MAX_DEVICES = 20;

export class Push {
  private file: string;
  private state: { vapid?: Vapid; devices: PushDevice[] } | null = null;

  constructor(
    home: string,
    private post: (url: string, init: RequestInit) => Promise<{ status: number }> = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
  ) {
    this.file = join(home, "push.json");
  }

  /** Read it again (the home moved here). */
  reload() {
    this.state = null;
  }

  private load() {
    if (this.state) return this.state;
    try {
      this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { devices: [] };
    } catch {
      this.state = { devices: [] };
    }
    this.state!.devices ??= [];
    return this.state!;
  }

  private save() {
    writeFileSync(this.file, JSON.stringify(this.state, null, 2), { mode: 0o600 });
  }

  /** The public key browsers subscribe with; made on first use. */
  key(): string {
    const s = this.load();
    if (!s.vapid) {
      s.vapid = newVapid();
      this.save();
    }
    return s.vapid.publicKey;
  }

  devices() {
    return this.load().devices.map((d) => ({ id: deviceId(d.endpoint), label: d.label, since: d.since }));
  }

  /** Keep a device (again, if it subscribed before: its keys may be new). */
  add(d: Omit<PushDevice, "since">) {
    const why = invalid(d);
    if (why) throw new Error(why);
    const s = this.load();
    s.devices = [...s.devices.filter((x) => x.endpoint !== d.endpoint), { endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, origin: d.origin, label: d.label.slice(0, 60) || "A device", since: new Date().toISOString() }].slice(-MAX_DEVICES);
    this.save();
    return this.devices();
  }

  remove(id: string) {
    const s = this.load();
    s.devices = s.devices.filter((d) => deviceId(d.endpoint) !== id);
    this.save();
    return this.devices();
  }

  /** Send to every device; one that is gone (404, 410) is dropped. Failures are otherwise quiet: a notice is not worth retrying. */
  async send(m: PushMessage): Promise<{ sent: number; dropped: number }> {
    const s = this.load();
    if (!s.devices.length) return { sent: 0, dropped: 0 };
    const vapid = s.vapid ?? (this.key(), s.vapid!);
    const payload = Buffer.from(JSON.stringify(m));
    let sent = 0;
    const gone: string[] = [];
    await Promise.all(
      s.devices.map(async (d) => {
        try {
          const subject = d.origin.startsWith("https://") ? d.origin : "mailto:jin@localhost.invalid";
          const res = await this.post(d.endpoint, {
            method: "POST",
            headers: { TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: vapidAuth(d.endpoint, vapid, subject) },
            body: new Uint8Array(encrypt(payload, d.p256dh, d.auth)),
          });
          if (res.status === 404 || res.status === 410) gone.push(d.endpoint);
          else if (res.status < 300) sent++;
        } catch {
          // offline, or the service is down: this notice is lost; the next one tries again
        }
      }),
    );
    if (gone.length) {
      s.devices = s.devices.filter((d) => !gone.includes(d.endpoint));
      this.save();
    }
    return { sent, dropped: gone.length };
  }
}
