import { type NextRequest, NextResponse } from "next/server";
import { requestsFor } from "@/lib/login";

/** Sign-ins waiting for approval: a signed-in device sees them (src/components/SignInRequests.tsx). */
export function GET(req: NextRequest) {
  return NextResponse.json(requestsFor(req.headers.get("cookie")));
}
