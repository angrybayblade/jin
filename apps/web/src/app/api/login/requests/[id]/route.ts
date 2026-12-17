import { type NextRequest, NextResponse } from "next/server";
import { decide } from "@/lib/login";

/** A signed-in device approves (`{ approve: true }`) or denies a waiting sign-in. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { approve } = (await req.json().catch(() => ({}))) as { approve?: boolean };
  if (!decide(req.headers.get("cookie"), id, approve === true)) return NextResponse.json({ error: "That sign-in is no longer waiting." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
