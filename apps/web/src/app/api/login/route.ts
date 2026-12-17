import { type NextRequest, NextResponse } from "next/server";
import { clientOf } from "@/gate";
import { daemon } from "@/lib/daemon";
import { attempt, signOut } from "@/lib/login";

/**
 * Sign this device in with your password and a code from your authenticator (or a recovery code).
 * 202 while a signed-in device has to approve it (src/app/api/login/wait asks how that stands).
 */
export async function POST(req: NextRequest) {
  const { password, code } = (await req.json().catch(() => ({}))) as { password?: string; code?: string };
  const r = await attempt({ password: String(password ?? ""), code: String(code ?? ""), source: clientOf((n) => req.headers.get(n)) }, req.headers.get("user-agent") ?? "");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  // Your Mac hears of a request, and of a recovery code used (the daemon keeps it for jin there to show).
  if (r.notice) void daemon("/api/login/notice", { method: "POST", json: r.notice, local: true }).catch(() => {});
  return NextResponse.json(r.waiting ? { waiting: r.waiting } : { ok: true }, { status: r.waiting ? 202 : 200, headers: { "set-cookie": r.cookie } });
}

/** Sign this device out. */
export async function DELETE(req: NextRequest) {
  return NextResponse.json({ ok: true }, { headers: { "set-cookie": signOut(req.headers.get("cookie")) } });
}
