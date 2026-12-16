"use client";
import { useState } from "react";
import { ThermalMark } from "@/components/ThermalMark";

export function LoginForm({ next }: { next: string }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password, code }) }).catch(() => null);
    setBusy(false);
    if (res?.ok) return window.location.replace(next);
    setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not reach jin.");
    setCode("");
  };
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
      </form>
    </main>
  );
}
