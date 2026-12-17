"use client";
import { useEffect, useState } from "react";
import { ThermalMark } from "@/components/ThermalMark";

export function LoginForm({ next }: { next: string }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Waiting for a signed-in device's approval: the words both show.
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const res = await fetch("/api/login/wait", { cache: "no-store" }).catch(() => null);
      const { state } = ((await res?.json().catch(() => null)) as { state?: string } | null) ?? {};
      if (state === "approved") return window.location.replace(next);
      if (state === "denied" || state === "gone") {
        setWaiting(null);
        setError(state === "denied" ? "The sign-in was denied." : "Nobody approved it in time: sign in again.");
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting, next]);
  const recoveryInstead = async () => {
    await fetch("/api/login/wait", { method: "DELETE" }).catch(() => null);
    setWaiting(null);
    setRecovery(true);
    setCode("");
    setError(null);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password, code }) }).catch(() => null);
    setBusy(false);
    if (res?.status === 202) return setWaiting(((await res.json()) as { waiting: string }).waiting);
    if (res?.ok) return window.location.replace(next);
    setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not reach jin.");
    setCode("");
  };
  if (waiting)
    return (
      <main className="login-page">
        <div className="login-card" role="status">
          <ThermalMark size={36} animated variant="blob" />
          <h1>Approve this sign-in</h1>
          <p className="meta">On a device that is signed in to jin, approve it. That device shows these words:</p>
          <p className="sign-in-words">{waiting}</p>
          <p className="meta">Waiting… (the request lasts 5 minutes)</p>
          <button type="button" className="button quiet small" onClick={() => void recoveryInstead()}>
            No signed-in device at hand? Use a recovery code
          </button>
        </div>
      </main>
    );
  return (
    <main className="login-page">
      <form className="login-card" onSubmit={submit}>
        <ThermalMark size={36} animated={false} variant="blob" />
        <h1>Sign in to jin</h1>
        <p className="meta">{recovery ? "Your password, and one of your recovery codes. Each code works once." : "Your password, and the 6-digit code from your authenticator."}</p>
        {/* For password managers: the one account there is. */}
        <input type="text" name="username" value="jin" autoComplete="username" readOnly hidden />
        <input className="login-password" type="password" name="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="Password" autoFocus required aria-label="Password" />
        <input
          className="login-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={recovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          pattern={recovery ? undefined : "[0-9]{6}"}
          maxLength={recovery ? 20 : 6}
          placeholder={recovery ? "xxxx-xxxx-xxxx" : "123456"}
          required
          aria-label={recovery ? "Recovery code" : "Code"}
        />
        {error && <p className="machine-error">{error}</p>}
        <button type="submit" className="button primary" disabled={busy || !password || !code.trim()}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <button type="button" className="button quiet small" onClick={() => (setRecovery(!recovery), setCode(""), setError(null))}>
          {recovery ? "Use a code from the authenticator" : "Use a recovery code"}
        </button>
        <a className="button quiet small" href="/claim">
          Lost the password or the authenticator? Claim jin again
        </a>
      </form>
    </main>
  );
}
