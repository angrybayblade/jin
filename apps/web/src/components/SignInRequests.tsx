"use client";
import { useCallback, useEffect, useRef, useState } from "react";

interface SignInRequest {
  id: string;
  at: number;
  device: string;
  source: string;
  words: string;
}

/**
 * A device that is signed in approves the next one (src/lib/login.ts): while one waits, this asks
 * here, with the two words the waiting device shows. Asked every few seconds while the page is in
 * view, and at once when it comes back into view. Only on a device signed in from elsewhere (the
 * layout decides): jin opened on its own machine has nobody to approve.
 */
export function SignInRequests() {
  const [requests, setRequests] = useState<SignInRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const load = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    const res = await fetch("/api/login/requests", { cache: "no-store" }).catch(() => null);
    // Signed out meanwhile (from your Mac, or the session ran out): the sign-in page answers, not a list.
    const list = res?.ok ? ((await res.json().catch(() => null)) as SignInRequest[] | null) : null;
    if (Array.isArray(list)) setRequests(list);
  }, []);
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
    const res = await fetch(`/api/login/requests/${encodeURIComponent(r.id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approve }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not reach jin.");
    setRequests((l) => l.filter((x) => x.id !== r.id));
    void load();
  };
  return (
    // Escape is not an answer: the request stays until it is approved, denied, or expires.
    <dialog ref={dialog} className="modal" onCancel={(e) => e.preventDefault()} aria-labelledby="sign-in-request-title">
      {r && (
        <div className="modal-body">
          <header className="modal-header">
            <h2 id="sign-in-request-title">A device wants to sign in to jin</h2>
          </header>
          <p>
            <strong>{r.device}</strong>, from {r.source}, at {new Date(r.at).toLocaleTimeString()}.
          </p>
          <p className="meta">Approve it only if it is you, and the device shows these words:</p>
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
