import { type NextRequest, NextResponse } from "next/server";
import { isAsset, isClaim, isLoopback, refusal } from "./gate";
import { signedIn } from "./lib/login";

/** What a device that is not signed in may still load: the sign-in page and its routes (waiting for approval too), the claim page (on localhost only: src/gate.ts), and what they need. */
const open = (path: string) => /^\/(login|api\/login|api\/login\/wait)$/.test(path) || isClaim(path) || isAsset(path);

/**
 * Every request passes here first.
 *
 * - Who is answered (src/gate.ts): requests addressed to this machine and, behind a signing-in
 *   proxy, the people JIN_WEB_EMAILS lists. Live connections get the same check in server.ts.
 * - From another device (not loopback), only a signed-in one (src/lib/login.ts: a TOTP code, then
 *   a session cookie): anything else goes to the sign-in page, or is refused if it is not a page.
 * - Pages under /m/<machine>/ (another machine's tasks) talk to that machine: the machine goes
 *   in an `x-jin-machine` header the server reads, for the page and the server actions it posts
 *   alike. Next hands the proxy's response headers to the page it renders; acceptance A17 checks
 *   this still holds.
 */
export { allowedHost, allowedPerson, hostOf } from "./gate";

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const no = refusal(req.headers.get("host"), req.headers.get("x-exedev-email"), path);
  if (no) return new NextResponse(no.text, { status: no.status, headers: { "content-type": "text/plain" } });
  if (!isLoopback(req.headers.get("host")) && !open(path) && !signedIn(req.headers.get("cookie"))) {
    // A page: to the sign-in, and back after it. An action, a data fetch: refused.
    if (req.method === "GET" && !req.headers.get("rsc") && !req.headers.get("next-action")) {
      // Absolute, on the address the browser used (Next takes no relative redirect here).
      const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.nextUrl.protocol.replace(/:$/, "");
      const to = new URL(`${proto}://${req.headers.get("host")}/login`);
      to.searchParams.set("next", path + req.nextUrl.search);
      return NextResponse.redirect(to, 307);
    }
    return new NextResponse("Sign in first.", { status: 401, headers: { "content-type": "text/plain" } });
  }
  const m = /^\/m\/([a-z0-9-]+)(\/.*)?$/.exec(req.nextUrl.pathname);
  const res = NextResponse.next();
  if (m) res.headers.set("x-jin-machine", m[1]!);
  return res;
}

// Everything, the app's own assets included (a rebound page must not read anything).
export const config = { matcher: ["/:path*"] };
