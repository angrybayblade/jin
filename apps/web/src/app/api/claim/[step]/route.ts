import { type NextRequest, NextResponse } from "next/server";
import { isLocalName } from "@/gate";
import { daemon, DaemonError } from "@/lib/daemon";

const STEPS = new Set(["status", "start", "finish", "password"]);

/**
 * A step of claiming the sign-in (src/app/claim), passed to this machine's daemon with the link's
 * token, which it checks. On localhost only (src/gate.ts refuses it anywhere else first).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  if (!STEPS.has(step) || !isLocalName(req.headers.get("host"))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return NextResponse.json(await daemon(`/api/login/claim/${step}`, { method: "POST", json: { token: json.token, password: json.password, code: json.code }, local: true }));
  } catch (err) {
    const status = err instanceof DaemonError ? err.status : 502;
    // The daemon's reason, without the request it answered.
    return NextResponse.json({ error: (err instanceof Error ? err.message : String(err)).replace(/^[A-Z]+ \/\S*: /, "") }, { status });
  }
}
