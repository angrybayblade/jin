import { redirect } from "next/navigation";
import { enrolled } from "@/lib/login";
import { LoginForm } from "./LoginForm";

export const metadata = { title: "Sign in · jin" };

/** jin opened from another device: a code from your authenticator first. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  // Nothing to sign in with yet: claim it first.
  if (!enrolled()) redirect("/claim");
  const { next } = await searchParams;
  // Back to where it was going, on this site only.
  const to = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return <LoginForm next={to} />;
}
