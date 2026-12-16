import { ClaimForm } from "./ClaimForm";

export const metadata = { title: "Claim · jin" };
export const dynamic = "force-dynamic";

/**
 * Claiming jin's sign-in on its home: on localhost only (src/gate.ts), opened from jin on your Mac
 * through a forwarded port, with a one-time link (#token). Here you set the password and the
 * authenticator that every other device then signs in with.
 */
export default function ClaimPage() {
  const address = (process.env.JIN_WEB_HOSTS ?? "").split(",")[0]?.trim() || null;
  return <ClaimForm address={address} />;
}
