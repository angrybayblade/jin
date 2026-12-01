import { type NextRequest, NextResponse } from "next/server";
import { refusal } from "./gate";

/**
 * Every request passes here first.
 *
 * - Who is answered (src/gate.ts): requests addressed to this machine and, behind a signing-in
 *   proxy, the people JIN_WEB_EMAILS lists. Live connections get the same check in server.ts.
 * - Pages under /m/<machine>/ (another machine's tasks) talk to that machine: the machine goes
 *   in an `x-jin-machine` header the server reads, for the page and the server actions it posts
 *   alike. Next hands the proxy's response headers to the page it renders; acceptance A17 checks
 *   this still holds.
 */
export { allowedHost, allowedPerson, hostOf } from "./gate";

export function proxy(req: NextRequest) {
  const no = refusal(req.headers.get("host"), req.headers.get("x-exedev-email"));
  if (no) return new NextResponse(no.text, { status: no.status, headers: { "content-type": "text/plain" } });
  const m = /^\/m\/([a-z0-9-]+)(\/.*)?$/.exec(req.nextUrl.pathname);
  const res = NextResponse.next();
  if (m) res.headers.set("x-jin-machine", m[1]!);
  return res;
}

// Everything, the app's own assets included (a rebound page must not read anything).
export const config = { matcher: ["/:path*"] };
