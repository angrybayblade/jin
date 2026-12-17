import { ClaimForm } from "./ClaimForm";

export const metadata = { title: "Claim · jin" };
export const dynamic = "force-dynamic";

/**
 * Claiming jin's sign-in, at its public address: a browser asks, jin on your Mac approves it
 * (both show the same two words), and then this browser sets the password and the authenticator
 * that every device signs in with.
 */
export default function ClaimPage() {
  const address = (process.env.JIN_WEB_HOSTS ?? "").split(",")[0]?.trim() || null;
  return <ClaimForm address={address} />;
}
