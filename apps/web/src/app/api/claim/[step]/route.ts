import { type NextRequest, NextResponse } from "next/server";
import { clientOf } from "@/gate";
import { daemon, DaemonError } from "@/lib/daemon";
import { describe, twoWords } from "@/lib/login";

const STEPS = new Set(["ask", "status", "start", "finish", "password"]);

/**
 * A step of claiming the sign-in (src/app/claim), passed to this machine's daemon, which checks
 * the claim's token. `ask` makes the claim: the browser, where it came from and two words go to
 * jin on your Mac, which approves or denies it; the rest need it approved.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  if (!STEPS.has(step)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const sent =
    step === "ask"
      ? { device: describe(req.headers.get("user-agent") ?? ""), source: clientOf((n) => req.headers.get(n)), words: twoWords() }
      : { token: json.token, password: json.password, code: json.code };
  try {
    return NextResponse.json(await daemon(step === "ask" ? "/api/login/claim" : `/api/login/claim/${step}`, { method: "POST", json: sent, local: true }));
  } catch (err) {
    const status = err instanceof DaemonError ? err.status : 502;
    // The daemon's reason, without the request it answered.
    return NextResponse.json({ error: (err instanceof Error ? err.message : String(err)).replace(/^[A-Z]+ \/\S*: /, "") }, { status });
  }
}
