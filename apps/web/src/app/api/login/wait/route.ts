import { type NextRequest, NextResponse } from "next/server";
import { giveUp, waitingFor } from "@/lib/login";

/** Where this device's sign-in stands while it waits for a signed-in device's approval; once approved, its session. */
export function GET(req: NextRequest) {
  const r = waitingFor(req.headers.get("cookie"));
  if (r.state !== "approved") return NextResponse.json({ state: r.state });
  const res = NextResponse.json({ state: r.state });
  for (const c of r.cookies) res.headers.append("set-cookie", c);
  return res;
}

/** This device stops waiting (it signs in another way). */
export function DELETE(req: NextRequest) {
  return NextResponse.json({ ok: true }, { headers: { "set-cookie": giveUp(req.headers.get("cookie")) } });
}
