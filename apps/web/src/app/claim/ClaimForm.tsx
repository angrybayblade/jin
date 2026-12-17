"use client";
import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { ThermalMark } from "@/components/ThermalMark";

type Status = { state: "waiting" | "approved" | "denied"; words: string; enrolled: boolean; hasPassword: boolean; label: string };
type Secrets = { secret: string; uri: string; recovery: string[] };
type Stage =
  | { at: "loading" }
  | { at: "ask"; error?: string }
  | { at: "waiting"; words: string }
  | { at: "choose"; status: Status }
  | { at: "password"; reset: boolean; status: Status }
  | { at: "scan"; secrets: Secrets }
  | { at: "done"; what: string };

const call = async <T,>(step: string, json: Record<string, unknown>): Promise<T> => {
  const res = await fetch(`/api/claim/${step}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `jin answered ${res.status}`);
  return out;
};
/** This tab's claim, kept through a reload (and only in this tab). */
const KEY = "jin-claim";

/**
 * The steps of claiming: ask, and wait for jin on your Mac to approve (both show the same words);
 * then a password, and a new authenticator confirmed with a code (or a new password alone).
 */
export function ClaimForm({ address }: { address: string | null }) {
  const [token, setToken] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>({ at: "loading" });
  const [one, setOne] = useState("");
  const [two, setTwo] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const forget = (why?: string) => (sessionStorage.removeItem(KEY), setToken(null), setStage({ at: "ask", error: why }));
  const onStatus = (status: Status) => {
    if (status.state === "denied") return forget("The claim was denied.");
    if (status.state === "waiting") return setStage({ at: "waiting", words: status.words });
    setStage(status.enrolled && status.hasPassword ? { at: "choose", status } : { at: "password", reset: true, status });
  };
  // A claim this tab already made (a reload): where it stands.
  useEffect(() => {
    const t = sessionStorage.getItem(KEY);
    if (!t) return setStage({ at: "ask" });
    setToken(t);
    call<Status>("status", { token: t }).then(onStatus, () => forget());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Waiting: asked again every two seconds.
  const waiting = stage.at === "waiting";
  useEffect(() => {
    if (!waiting || !token) return;
    const timer = setInterval(() => void call<Status>("status", { token }).then((s) => s.state !== "waiting" && onStatus(s), (e: Error) => forget(e.message)), 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, token]);
  const go = async (p: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await p();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const ask = () =>
    void go(async () => {
      const r = await call<{ token: string; words: string }>("ask", {});
      sessionStorage.setItem(KEY, r.token);
      setToken(r.token);
      setStage({ at: "waiting", words: r.words });
    });
  const short = [...one].length < 12;
  const differ = Boolean(two) && one !== two;
  const where = address ? `https://${address}` : "jin's address";
  return (
    <main className="login-page">
      <div className="login-card claim-card">
        <ThermalMark size={36} animated={false} variant="blob" />
        <h1>Claim jin</h1>
        {stage.at === "loading" && <p className="meta">Checking…</p>}
        {stage.at === "ask" && (
          <>
            <p className="meta">Set up the sign-in for {where}, or change its password or authenticator. jin on your Mac approves this first: Machines → the home → Sign-in.</p>
            {stage.error && <p className="machine-error">{stage.error}</p>}
            <button type="button" className="button primary" disabled={busy} onClick={ask}>
              {busy ? "Asking…" : "Ask to claim"}
            </button>
          </>
        )}
        {stage.at === "waiting" && (
          <div role="status" className="claim-form">
            <p className="meta">Approve it in jin on your Mac (Machines → the home → Sign-in). It shows these words:</p>
            <p className="sign-in-words">{stage.words}</p>
            <p className="meta">Waiting… (the claim lasts 15 minutes)</p>
          </div>
        )}
        {stage.at === "choose" && (
          <>
            <p className="meta">The sign-in for {where} is set up. Change the password, or set it all up again with a new authenticator. Either way, every device signs in again.</p>
            <button type="button" className="button primary" onClick={() => setStage({ at: "password", reset: false, status: stage.status })}>
              New password
            </button>
            <button type="button" className="button quiet small" onClick={() => setStage({ at: "password", reset: true, status: stage.status })}>
              Set it all up again
            </button>
          </>
        )}
        {stage.at === "password" && (
          <form
            className="claim-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (short || differ || !token) return;
              void go(async () => {
                if (stage.reset) setStage({ at: "scan", secrets: await call<Secrets>("start", { token, password: one }) });
                else (await call("password", { token, password: one }), sessionStorage.removeItem(KEY), setStage({ at: "done", what: "The new password is set." }));
              });
            }}
          >
            <p className="meta">{stage.reset ? `A password for ${where}: every device signs in with it and a code from your authenticator. At least 12 characters.` : "A new password, at least 12 characters."}</p>
            <input type="text" name="username" value="jin" autoComplete="username" readOnly hidden />
            <input className="login-password" type="password" autoComplete="new-password" placeholder="Password" aria-label="Password" value={one} onChange={(e) => setOne(e.target.value)} autoFocus disabled={busy} />
            <input className="login-password" type="password" autoComplete="new-password" placeholder="Again" aria-label="Password again" value={two} onChange={(e) => setTwo(e.target.value)} disabled={busy} />
            {differ && <p className="machine-error">The two are not the same.</p>}
            <button type="submit" className="button primary" disabled={busy || short || !two || differ}>
              {busy ? "Saving…" : stage.reset ? "Next: the authenticator" : "Set the password"}
            </button>
          </form>
        )}
        {stage.at === "scan" && (
          <form
            className="claim-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!token) return;
              void go(async () => (await call("finish", { token, code }), sessionStorage.removeItem(KEY), setStage({ at: "done", what: "The sign-in is set up." })));
            }}
          >
            <p className="meta">Scan this with your authenticator (1Password, Google Authenticator, Authy…), or type the key in. Keep the recovery codes somewhere safe: each stands in for a code once. Neither is shown again.</p>
            <div className="login-qr" dangerouslySetInnerHTML={{ __html: renderSVG(stage.secrets.uri, { border: 1 }) }} />
            <code className="claim-key">{stage.secrets.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            <code className="claim-key claim-recovery">{stage.secrets.recovery.join("\n")}</code>
            <p className="meta">Then type the code it shows, to check it works.</p>
            <input className="login-code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="123456" aria-label="Code" disabled={busy} />
            <button type="submit" className="button primary" disabled={busy || code.length !== 6}>
              {busy ? "Checking…" : "Finish"}
            </button>
          </form>
        )}
        {stage.at === "done" && (
          <>
            <p className="meta">{stage.what} Every device now signs in at {where} with the password and a code.</p>
            <a className="button primary" href="/login">
              Sign in
            </a>
          </>
        )}
        {error && <p className="machine-error">{error}</p>}
      </div>
    </main>
  );
}
