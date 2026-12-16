/**
 * Who jin's web server answers, for pages (src/proxy.ts) and live connections alike (server.ts,
 * which relays them to the daemons): requests addressed to this machine, and, behind a proxy that
 * signs people in, only the people it lists. No dependencies: the relay loads it as it is.
 *
 * - Only requests addressed to this machine are answered. jin listens on 127.0.0.1, but a web page
 *   elsewhere can point a name of its own at 127.0.0.1 (DNS rebinding) and then read jin's pages
 *   and call its actions as if it were jin's own. Such a request still names that other host, so
 *   anything not addressed to loopback (or a name in JIN_WEB_HOSTS: jin reached over Tailscale or
 *   exe.dev; docs/security.md 8c) is refused.
 * - Behind a proxy that signs people in (exe.dev's, for jin on a VM opened from a phone),
 *   JIN_WEB_EMAILS lists who may use jin: every request must carry the proxy's X-ExeDev-Email for
 *   one of them, whatever host it names, or it is refused.
 * - Opened only from other devices (JIN_WEB_REMOTE_ONLY: jin's web app on its home, behind a tunnel),
 *   no name stands for this machine's own user: a tunnel that rewrites the host to localhost gets
 *   nobody past the sign-in. On localhost (from your Mac, through a forwarded port) it answers only
 *   the claim page, where the sign-in is set up with a one-time link from your Mac.
 * - The claim page answers on localhost only, here and everywhere: never at a public address.
 */
const REMOTE_ONLY = process.env.JIN_WEB_REMOTE_ONLY === "1";
const LOCAL_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const list = (v: string | undefined) =>
  new Set(
    (v ?? "")
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );
export const extraHosts = list(process.env.JIN_WEB_HOSTS);
const emails = list(process.env.JIN_WEB_EMAILS);

/** The host a request is addressed to, without its port. */
export function hostOf(header: string | null | undefined): string {
  const h = (header ?? "").trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.replace(/:\d+$/, "");
}

/** Addressed to localhost, by name (whether that stands for you depends on where this runs: isLoopback). */
export const isLocalName = (header: string | null | undefined) => LOCAL_NAMES.has(hostOf(header));

/** Addressed to this machine's own loopback, standing for its own user (jin opened here, or through an SSH tunnel): no sign-in asked. Never on a home opened only from other devices. */
export const isLoopback = (header: string | null | undefined) => !REMOTE_ONLY && isLocalName(header);

/** The claim page and its steps (src/app/claim, src/app/api/claim). */
export const isClaim = (path: string) => /^\/(claim|api\/claim\/[a-z]+)$/.test(path);
/** What a page needs to load before anyone is signed in (the sign-in and claim pages' scripts, styles, fonts, icons). */
export const isAsset = (path: string) => /^\/(manifest\.webmanifest|favicon\.ico|icon\.svg|icon-\d+\.png|apple-touch-icon\.png|healthz)$|^\/(_next\/static|fonts)\//.test(path);

export const allowedHost = (header: string | null | undefined) => isLocalName(header) || extraHosts.has(hostOf(header));

/** Who the signing-in proxy says this is, when jin requires one (JIN_WEB_EMAILS): true when it is one of them, or none is required. */
export const allowedPerson = (email: string | null | undefined) => !emails.size || emails.has((email ?? "").trim().toLowerCase());

/**
 * Why a request is refused (421: not addressed here, or not answered at that address; 403: not
 * signed in to the proxy as someone listed; 404: the claim page, asked for at a public address),
 * or null. `path` is a page's (a live connection has none: never the claim's).
 */
export function refusal(host: string | null | undefined, email: string | null | undefined, path?: string): { status: 421 | 403 | 404; text: string } | null {
  if (!allowedHost(host)) return { status: 421, text: `jin answers only requests addressed to ${REMOTE_ONLY ? "its own address" : "this machine (127.0.0.1 or localhost)"}${extraHosts.size ? `${REMOTE_ONLY ? "," : " or"} ${[...extraHosts].join(", ")}` : ""}; this one named ${hostOf(host) || "no host"}.` };
  const local = isLocalName(host);
  const claim = path !== undefined && isClaim(path);
  if (claim && !local) return { status: 404, text: "Not found." };
  // Localhost on the home (the forwarded port from your Mac): the claim page, and what it loads; nothing else.
  if (local && REMOTE_ONLY) return claim || (path !== undefined && isAsset(path)) ? null : { status: 421, text: `On localhost, jin here answers only its claim page: open it from jin on your Mac. Everything else is at ${[...extraHosts].join(", ") || "its own address"}.` };
  // Not through the proxy (from this machine itself): the claim page needs no proxy sign-in.
  if (!allowedPerson(email) && !(local && claim)) return { status: 403, text: email ? "jin is not shared with the exe.dev account you are signed in as." : "Sign in to exe.dev to use jin here (the request came without an exe.dev sign-in)." };
  return null;
}

/** The header the web server (server.ts) puts on every request: the address its connection came from. Whatever a client sends under this name is replaced. */
export const PEER = "x-jin-peer";

/**
 * Where a request came from, for locking out a guesser (src/lib/login.ts). The connection's own
 * address; when that is this machine (a tunnel or proxy running here, as Reach from web has), the
 * visitor it reports: Cloudflare's CF-Connecting-IP (Cloudflare sets it, a visitor cannot), else
 * the last X-Forwarded-For (the one the proxy added; the earlier ones are the visitor's own). Behind
 * another proxy a visitor can make these up, but a made-up address only spreads its guesses: each
 * still needs the password, and wrong codes after it lock every device.
 */
export function clientOf(get: (name: string) => string | null | undefined): string {
  const peer = (get(PEER) ?? "").trim() || "unknown";
  const local = /^(127\.|::1$|::ffff:127\.)/.test(peer);
  if (!local) return peer;
  return (get("cf-connecting-ip") ?? get("x-forwarded-for")?.split(",").at(-1) ?? "").trim() || peer;
}
