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
 */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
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

/** Addressed to this machine's own loopback (jin opened here, or through an SSH tunnel): no sign-in asked. */
export const isLoopback = (header: string | null | undefined) => LOOPBACK.has(hostOf(header));

export const allowedHost = (header: string | null | undefined) => {
  const host = hostOf(header);
  return LOOPBACK.has(host) || extraHosts.has(host);
};

/** Who the signing-in proxy says this is, when jin requires one (JIN_WEB_EMAILS): true when it is one of them, or none is required. */
export const allowedPerson = (email: string | null | undefined) => !emails.size || emails.has((email ?? "").trim().toLowerCase());

/** Why a request is refused (421: not addressed here; 403: not signed in as someone listed), or null. */
export function refusal(host: string | null | undefined, email: string | null | undefined): { status: 421 | 403; text: string } | null {
  if (!allowedHost(host)) return { status: 421, text: `jin answers only requests addressed to this machine (127.0.0.1 or localhost${extraHosts.size ? ` or ${[...extraHosts].join(", ")}` : ""}); this one named ${hostOf(host) || "no host"}.` };
  if (!allowedPerson(email)) return { status: 403, text: email ? "jin is not shared with the exe.dev account you are signed in as." : "Sign in to exe.dev to use jin here (the request came without an exe.dev sign-in)." };
  return null;
}
