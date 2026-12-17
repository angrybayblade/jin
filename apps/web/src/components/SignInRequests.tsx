"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { decideClaim, decideSignIn, pendingApprovals } from "@/app/actions";

interface SignInRequest {
  id: string;
  at: number;
  device: string;
  source: string;
  words: string;
  /** A claim (a new password or authenticator: only jin on your Mac decides those), else a sign-in. */
  claim?: boolean;
}

/**
 * A device that is signed in approves the next one (src/lib/login.ts): while one waits, this asks
 * here, with the two words the waiting device shows. Asked every few seconds while the page is in
 * view, and at once when it comes back into view. On a device signed in at the home's address it
 * asks that web server; in jin on your Mac (`here`, on loopback) it asks the home's daemon, and
 * shows the claims too, which only it approves.
 */
export function SignInRequests({ here = false }: { here?: boolean }) {
  const [requests, setRequests] = useState<SignInRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const load = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    if (here) {
      // The home unreachable for now: what shows stays until it answers.
      const r = await pendingApprovals().catch(() => null);
      if (r && !("error" in r)) setRequests([...r.claims.map((c) => ({ ...c, claim: true })), ...r.requests]);
      return;
    }
    const res = await fetch("/api/login/requests", { cache: "no-store" }).catch(() => null);
    // Signed out meanwhile (from your Mac, or the session ran out): the sign-in page answers, not a list.
    const list = res?.ok ? ((await res.json().catch(() => null)) as SignInRequest[] | null) : null;
    if (Array.isArray(list)) setRequests(list);
  }, [here]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [load]);
  const r = requests[0];
  useEffect(() => {
    const d = dialog.current;
    if (r && d && !d.open) d.showModal();
    if (!r && d?.open) d.close();
  }, [r]);
  const decide = async (approve: boolean) => {
    if (!r) return;
    setBusy(true);
    setError(null);
    let failed: string | null = null;
    if (here) {
      const out = await (r.claim ? decideClaim : decideSignIn)(r.id, approve).catch(() => ({ error: "Could not reach jin." }));
      if ("error" in out) failed = out.error;
    } else {
      const res = await fetch(`/api/login/requests/${encodeURIComponent(r.id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approve }) }).catch(() => null);
      if (!res?.ok) failed = ((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not reach jin.";
    }
    setBusy(false);
    setError(failed);
    setRequests((l) => l.filter((x) => x.id !== r.id));
    void load();
  };
  return (
    // Escape is not an answer: the request stays until it is approved, denied, or expires.
    <dialog ref={dialog} className="modal" onCancel={(e) => e.preventDefault()} aria-labelledby="sign-in-request-title">
      {r && (
        <div className="modal-body">
          <header className="modal-header">
            <h2 id="sign-in-request-title">{r.claim ? "A browser asks to claim jin's sign-in" : "A device wants to sign in to jin"}</h2>
          </header>
          <p>
            <strong>{r.device}</strong>, from {r.source}, at {new Date(r.at).toLocaleTimeString()}.
          </p>
          {r.claim && <p className="meta">Approved, it sets a new password or authenticator, and every device signs in again.</p>}
          <p className="meta">Approve it only if it is you, and the {r.claim ? "browser" : "device"} shows these words:</p>
          <p className="sign-in-words">{r.words}</p>
          {error && <p className="machine-error">{error}</p>}
          <footer className="modal-footer">
            <button type="button" className="button" disabled={busy} onClick={() => void decide(false)}>
              Deny
            </button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void decide(true)}>
              Approve
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
