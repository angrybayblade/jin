/**
 * Notifications on this device (Web Push), in the browser: whether it can get them, and turning
 * them on and off. The daemon keeps the subscription and sends to it (apps/daemon/src/webpush.ts);
 * public/sw.js shows what arrives. On iPhone and iPad only jin added to the Home Screen can
 * (iOS 16.4+), and only from an https address.
 */
import { addPushDevice, removePushDevice } from "@/lib/actions";
import type { PushDevices } from "@/lib/daemon";

export type PushState = "unsupported" | "home-screen" | "insecure" | "blocked" | "off" | "on";

const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** A name for this device in the list (the browser tells no more). */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(ua)) return "Mac browser";
  return "Browser";
}

/** A device's id, as the daemon makes it: a hash of its endpoint. */
async function idOf(endpoint: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

async function subscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Where this device stands, and its id when it is on. */
export async function pushState(devices: PushDevices["devices"]): Promise<{ state: PushState; id: string | null }> {
  if (!window.isSecureContext) return { state: "insecure", id: null };
  const can = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!can) return { state: ios() && !standalone() ? "home-screen" : "unsupported", id: null };
  if (Notification.permission === "denied") return { state: "blocked", id: null };
  const sub = await subscription().catch(() => null);
  if (!sub) return { state: "off", id: null };
  const id = await idOf(sub.endpoint);
  return { state: devices.some((d) => d.id === id) ? "on" : "off", id };
}

const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4)), (c) => c.charCodeAt(0));

/**
 * Turn notifications on for this device. Call it from a tap: iOS asks for permission only then,
 * so permission is asked first, before anything else waits.
 */
export async function enablePush(key: string): Promise<PushDevices | { error: string }> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { error: permission === "denied" ? "Notifications are blocked for jin in this browser's settings." : "Notifications were not allowed." };
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Made with another key (the home moved, or jin made a new one): start over.
  const want = keyBytes(key);
  const has = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && (!has || has.length !== want.length || has.some((b, i) => b !== want[i]))) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return addPushDevice(sub.toJSON() as { endpoint?: string; keys?: Record<string, string> }, deviceLabel(), location.origin);
}

/** Turn them off for this device: unsubscribed here, forgotten by the daemon. */
export async function disablePush(id: string): Promise<PushDevices | { error: string }> {
  await (await subscription().catch(() => null))?.unsubscribe().catch(() => {});
  return removePushDevice(id);
}

/** jin is on screen: what arrived is seen; the icon's badge goes (public/sw.js counts it). */
export function clearBadge() {
  try {
    void (navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => {});
    if ("caches" in window) void caches.delete("jin-badge").catch(() => {});
  } catch {
    // no badge here
  }
}
