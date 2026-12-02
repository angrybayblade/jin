import { type NextRequest, NextResponse } from "next/server";
import { attempt, signOut } from "@/lib/login";

/** Sign this device in with a code from your authenticator (or a recovery code). */
export async function POST(req: NextRequest) {
  const { code } = (await req.json().catch(() => ({}))) as { code?: string };
  const r = attempt(String(code ?? ""), req.headers.get("user-agent") ?? "");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true }, { headers: { "set-cookie": r.cookie } });
}

/** Sign this device out. */
export async function DELETE(req: NextRequest) {
  return NextResponse.json({ ok: true }, { headers: { "set-cookie": signOut(req.headers.get("cookie")) } });
}
