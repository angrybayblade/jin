import { afterAll, expect, test } from "bun:test";
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config";
import { type Notice, Notifier, pushMessage } from "../src/notify";
import { deviceId, encrypt, invalid, newVapid, Push, type PushMessage, vapidAuth } from "../src/webpush";

const home = mkdtempSync(join(tmpdir(), "jin-push-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const hmac = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();

/** A phone: its key pair and auth secret, and how it reads a push (RFC 8291, the receiving side). */
function phone() {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  const sub = { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") };
  const read = (msg: Buffer): string => {
    const salt = msg.subarray(0, 16);
    const rs = msg.readUInt32BE(16);
    const idlen = msg[20]!;
    const asPub = msg.subarray(21, 21 + idlen);
    const shared = ua.computeSecret(asPub);
    const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub, Buffer.from([1])]));
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
    const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
    const body = msg.subarray(21 + idlen);
    expect(body.length).toBeLessThanOrEqual(rs);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(body.subarray(body.length - 16));
    const plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
    // The last record ends with 0x02, then padding (none here).
    expect(plain[plain.length - 1]).toBe(2);
    return plain.subarray(0, plain.length - 1).toString();
  };
  return { sub, read };
}

test("a push is encrypted to the phone: it reads it, and nobody else can", () => {
  const p = phone();
  const msg = encrypt(Buffer.from('{"title":"jin"}'), p.sub.p256dh, p.sub.auth);
  expect(p.read(msg)).toBe('{"title":"jin"}');
  expect(msg.includes(Buffer.from("jin"))).toBe(false);
  expect(() => phone().read(msg)).toThrow();
});

test("encryption matches RFC 8291's worked example (Appendix A), byte for byte", () => {
  const as = createECDH("prime256v1");
  as.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const out = encrypt(Buffer.from("When I grow up, I want to be a watermelon"), "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg", Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), as);
  expect(out.toString("base64url")).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("the VAPID header is an ES256 JWT for the push service, signed with the daemon's key", () => {
  const v = newVapid();
  const h = vapidAuth("https://web.push.apple.com/abc", v, "https://jin.example.com", 1_000_000_000_000);
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
  expect(k).toBe(v.publicKey);
  const [head, claims, sig] = t!.split(".");
  expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({ aud: "https://web.push.apple.com", exp: 1_000_000_000 + 12 * 3600, sub: "https://jin.example.com" });
  const pub = Buffer.from(v.publicKey, "base64url");
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
});

test("only a known push service's https endpoint is kept", () => {
  const { sub } = phone();
  const ok = { ...sub, origin: "https://jin.example.com" };
  expect(invalid({ ...ok, endpoint: "https://web.push.apple.com/QW" })).toBeNull();
  expect(invalid({ ...ok, endpoint: "https://fcm.googleapis.com/fcm/send/x" })).toBeNull();
  expect(invalid({ ...ok, endpoint: "https://evil.example.com/web.push.apple.com" })).toMatch(/push service/);
  expect(invalid({ ...ok, endpoint: "http://web.push.apple.com/x" })).toMatch(/push service/);
  expect(invalid({ ...ok, endpoint: "https://web.push.apple.com/x", auth: "AAAA" })).toMatch(/auth/);
});

test("devices are kept (0600), sent to, and dropped when the service says they are gone", async () => {
  const a = phone();
  const b = phone();
  const posts: { url: string; init: RequestInit }[] = [];
  const push = new Push(home, async (url, init) => (posts.push({ url, init }), { status: url.endsWith("/gone") ? 410 : 201 }));
  push.add({ endpoint: "https://web.push.apple.com/a", ...a.sub, origin: "https://jin.example.com", label: "iPhone" });
  push.add({ endpoint: "https://web.push.apple.com/gone", ...b.sub, origin: "https://jin.example.com", label: "Old phone" });
  expect(statSync(join(home, "push.json")).mode & 0o777).toBe(0o600);
  expect(push.devices().map((d) => d.label)).toEqual(["iPhone", "Old phone"]);
  const m: PushMessage = { title: "P-1 · Claude 1", body: "Claude finished\nAll tests pass", tag: "term:t1:done", url: "/t/P-1?terminal=t1" };
  expect(await push.send(m)).toEqual({ sent: 1, dropped: 1 });
  const toA = posts.find((p) => p.url.endsWith("/a"))!;
  const headers = toA.init.headers as Record<string, string>;
  expect(headers["Content-Encoding"]).toBe("aes128gcm");
  expect(headers.Authorization).toMatch(/^vapid t=.+, k=/);
  expect(JSON.parse(a.read(Buffer.from(toA.init.body as Uint8Array)))).toEqual(m);
  expect(push.devices().map((d) => d.label)).toEqual(["iPhone"]);
  // Read again from the file: the same key, the same device.
  const again = new Push(home);
  expect(again.key()).toBe(push.key());
  expect(again.remove(deviceId("https://web.push.apple.com/a"))).toEqual([]);
});

const config = (mode: "local" | "vm" = "local") => ({ home, mode, webOrigin: "http://127.0.0.1:3917" }) as Config;
const notice = (over: Partial<Notice> = {}): Notice => ({ key: "k", title: "jin", body: "done", path: "/", ...over });

test("phones get what the desktop gets, unless you used jin in the last two minutes; a Mac forwards only its own", () => {
  const pushed: string[] = [];
  const forwarded: string[] = [];
  const n = new Notifier(config(), () => {});
  n.update({ enabled: true, sound: true });
  n.push = { send: (m) => pushed.push(m.tag), any: () => true };
  n.forward = (x, test) => forwarded.push(test ? `${x.key} (test)` : x.key);
  expect(n.notify(notice({ key: "a" }), 1_000_000)).toBeNull();
  // A window focused a minute ago: the phone stays quiet (the desktop still shows it).
  n.seen({ path: "/x", chat: null, terminal: null, focused: true, at: 1_000_000 });
  expect(n.notify(notice({ key: "b" }), 1_060_000)).toBeNull();
  // Unfocused since: the last focused moment still counts, until two minutes pass.
  n.seen({ path: "/x", chat: null, terminal: null, focused: false, at: 1_100_000 });
  expect(n.notify(notice({ key: "c" }), 1_110_000)).toBeNull();
  expect(n.notify(notice({ key: "d" }), 1_130_000)).toBeNull();
  // A test always goes; a relayed notice is not forwarded back.
  n.seen({ path: "/x", chat: null, terminal: null, focused: true, at: 1_200_000 });
  expect(n.notify(notice({ key: "t" }), 1_200_000, { test: true })).toBeNull();
  expect(n.notify(notice({ key: "r" }), 1_500_000, { relayed: true })).toBeNull();
  expect(pushed).toEqual(["a", "d", "t", "r"]);
  // The home is told it is a test, so it pushes even while you use jin.
  expect(forwarded).toEqual(["a", "b", "c", "d", "t (test)"]);
});

test("on the home, a Mac's forwarded notice goes to phones only, with the same checks", () => {
  const shown: string[] = [];
  const pushed: string[] = [];
  const n = new Notifier(config("vm"), (x) => shown.push(x.key));
  n.update({ enabled: true, sound: true });
  expect(n.pushOnly(notice({ key: "a" }), 1_000_000)).toBe("no phones");
  n.push = { send: (m) => pushed.push(m.tag), any: () => true };
  expect(n.pushOnly(notice({ key: "b" }), 1_000_000)).toBeNull();
  expect(n.pushOnly(notice({ key: "b" }), 1_001_000)).toBe("repeat");
  n.seen({ path: "/x", chat: null, terminal: null, focused: true, at: 1_000_000 });
  expect(n.pushOnly(notice({ key: "c" }), 1_010_000)).toBe("active");
  // A Mac's test goes anyway, even on the page it names.
  n.seen({ path: "/m/mac/", chat: null, terminal: null, focused: true, at: 1_010_000 });
  expect(n.pushOnly(notice({ key: "t", path: "/m/mac/" }), 1_010_000, true)).toBeNull();
  n.update({ enabled: false });
  expect(n.pushOnly(notice({ key: "d" }), 2_000_000)).toBe("off");
  expect(n.pushOnly(notice({ key: "t2" }), 2_000_000, true)).toBe("off");
  expect(pushed).toEqual(["b", "t"]);
  // Not kept for the Mac to show again.
  expect(n.since(0).notices).toEqual([]);
  expect(shown).toEqual([]);
});

test("a phone's notification: the subtitle leads the body; a tap opens the place, or where it happened", () => {
  expect(pushMessage({ key: "term:t1:done", title: "P-1 · Claude 1", subtitle: "Claude finished", body: "All green", path: "/t/P-1", terminal: "t1" })).toEqual({ title: "P-1 · Claude 1", body: "Claude finished\nAll green", tag: "term:t1:done", url: "/t/P-1?terminal=t1" });
  expect(pushMessage({ key: "gh", title: "PR", body: "a comment", path: "/desk", url: "https://github.com/o/r/pull/1" }).url).toBe("https://github.com/o/r/pull/1");
});
