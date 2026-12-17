"use client";
import { AgentPanel, AgentSelector, SidePanel, useMachineAgents } from "@/components/MachineAgents";
import { Empty } from "@/components/States";
import { Check, ChevronRight, Circle, Copy, ExternalLink, LoaderCircle, Monitor, Pencil, Plus, RefreshCw, Server, ShieldAlert, ShieldCheck, Trash2, Wrench, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  addMachine,
  cancelMachineSignIn,
  checkMachineAuth,
  getHub,
  setHub,
  setWeb,
  loginStatus,
  signOutEverywhere,
  signOutDevice,
  decideClaim,
  turnOffLogin,
  isolateMachine,
  clearMachineIsolation,
  setMachineHome,
  detectMachineWorkspaces,
  getMachine,
  removeMachine,
  rerunMachineSetup,
  setMachineToolToken,
  setupMachineWorkspace,
  startMachineSignIn,
  installMachineTool,
  installSetupTool,
  submitMachineSignInCode,
  cancelSetupSignIn,
  checkSetupAuth,
  getLocalStatus,
  getSetup,
  nameThisMachine,
  renameMachine,
  startSetupSignIn,
  submitSetupSignInCode,
  adoptSetupWorkspace,
  installSetupWorkspace,
} from "@/lib/actions";
import { AddPortPanel, PortList, PortPanel } from "@/components/MachinePorts";
import { AddWorkspacePanel, useWorkspaceList, WorkspaceList, WorkspacePanel, type WorkspaceCtl, type WorkspaceRow } from "@/components/MachineWorkspaces";
import type { HomeMoved, HubView, LoginStatus, Machine, MachineAuth, MachineStep, SetupState, WorkspaceProviderView } from "@/lib/daemon";
import { useArmedConfirm } from "@/lib/confirm";


/** Where a machine is, in a word. */
export function machineState(m: Machine): { label: string; tone: "ok" | "busy" | "bad" | "idle" } {
  if (m.isolated) return { label: "Isolated", tone: "bad" };
  if (m.busy && m.steps.some((s) => s.state === "running")) return { label: "Setting up", tone: "busy" };
  if (m.steps.some((s) => s.state === "failed")) return { label: "Setup failed", tone: "bad" };
  if (m.connected && m.outdated) return { label: "Update available", tone: "busy" };
  if (m.connected) return { label: "Connected", tone: "ok" };
  if (m.tunnel === "connecting") return { label: "Connecting", tone: "busy" };
  if (m.tunnel === "down") return { label: "Offline", tone: "bad" };
  return { label: "Not set up", tone: "idle" };
}

function StepIcon({ state }: { state: MachineStep["state"] }) {
  if (state === "done") return <Check size={14} className="step-done" />;
  if (state === "running") return <LoaderCircle size={14} className="spin" />;
  if (state === "failed") return <X size={14} className="step-failed" />;
  return <Circle size={14} className="step-pending" />;
}

export function Steps({ steps }: { steps: MachineStep[] }) {
  return (
    <ol className="machine-steps">
      {steps.map((s) => {
        const last = s.log.at(-1);
        const line = (
          <>
            <StepIcon state={s.state} />
            <span className="machine-step-label">{s.label}</span>
            {last && s.state !== "running" && s.state !== "failed" && <span className="machine-step-detail">{last}</span>}
          </>
        );
        return (
          <li key={s.id} className={`machine-step is-${s.state}`}>
            {s.state === "done" && s.log.length > 1 ? (
              <details>
                <summary className="machine-step-line">{line}</summary>
                <pre className="machine-log">{s.log.join("\n")}</pre>
              </details>
            ) : (
              <div className="machine-step-line">{line}</div>
            )}
            {s.error && <p className="machine-error">{s.error}</p>}
            {s.log.length > 0 && (s.state === "running" || s.state === "failed") && <pre className="machine-log">{s.log.slice(-8).join("\n")}</pre>}
          </li>
        );
      })}
    </ol>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="button small quiet"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check size={12} /> : <Copy size={12} />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** What a sign-in row can do: on a remote machine, or on this one. */
export interface SignInActions {
  /** Where the sign-in runs, for "Starting the sign-in on …". */
  where: string;
  start: (tool: string) => Promise<unknown>;
  cancel: (tool: string) => Promise<unknown>;
  code: (tool: string, code: string) => Promise<{ error: string } | null>;
  token?: (tool: string, token: string) => Promise<{ error: string } | null>;
  /** Install a missing tool there. */
  install?: (tool: string) => Promise<unknown>;
}

/** A sign-in's state in a few words: for its row in the main column and its head in the side panel. */
function authLine(auth: MachineAuth): string | undefined {
  if (auth.state === "signed-in") return auth.providers ? `Signed in to ${auth.account ?? "a provider"}` : `Signed in${auth.account ? ` as ${auth.account}` : ""}`;
  if (auth.state === "missing") return auth.outdated ? "Needs an update" : "Not installed";
  if (auth.state === "installing") return "Installing…";
  if (auth.state === "signed-out" && auth.installed) return "Installed · sign in to finish";
  if (auth.state === "waiting") return "Waiting for you";
  if (auth.state === "unknown") return "Checking…";
  if (auth.state === "failed") return "Sign-in failed";
  return auth.why;
}
const authTone = (auth: MachineAuth) => (auth.state === "signed-in" ? "ok" : auth.state === "waiting" || auth.state === "installing" ? "busy" : auth.state === "failed" ? "bad" : "idle");

/**
 * The main column's sign-ins: a row each, in a few words; picking one opens it in the side panel,
 * where signing in happens.
 */
export function SignInList({ auths, meta, checking = false, onCheck, picked, onPick }: { auths: MachineAuth[]; meta: string; /** A check is on its way. */ checking?: boolean; onCheck: () => void; picked: string | null; onPick: (tool: string) => void }) {
  return (
    <section className="md-card">
      <div className="md-card-head is-static">
        <h3>Sign-ins</h3>
        <span className="meta">{meta}</span>
        <button type="button" className="button small quiet md-card-action" onClick={onCheck} disabled={checking} title={checking ? "Checking who is signed in…" : "Check again"} aria-label="Check again">
          <RefreshCw size={12} className={checking ? "spin" : undefined} />
        </button>
      </div>
      <div className="md-card-body">
        <ul className="ws-list">
          {auths.map((a) => (
            <li key={a.tool}>
              <button type="button" className={`ws-row si-row ${picked === a.tool ? "is-picked" : ""}`} onClick={() => onPick(a.tool)} aria-pressed={picked === a.tool}>
                <span className={`machine-dot is-${authTone(a)}`} />
                <span className="ws-name">{a.label}</span>
                <span className="si-state">{authLine(a)}</span>
                <ChevronRight size={13} className="ws-chevron" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** One sign-in in the side panel: its state, signing in (the link, the code, a token) and what went wrong. */
export function SignInPanel({ actions, auth, refresh }: { actions: SignInActions; auth: MachineAuth; refresh: () => void }) {
  return (
    <SidePanel title={auth.label} meta={`signs in on ${actions.where}; no credentials are copied`}>
      <section className="md-card">
        <ul className="machine-auths">
          <SignIn key={auth.tool} actions={actions} auth={auth} refresh={refresh} />
        </ul>
      </section>
    </SidePanel>
  );
}

/** A sign-in with what it takes, in the side panel (which names it). */
function SignIn({ actions, auth, refresh }: { actions: SignInActions; auth: MachineAuth; refresh: () => void }) {
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => void p.then(refresh, (e) => setError(String(e)));
  const signedIn = auth.state === "signed-in";
  return (
    <li className={`machine-auth is-${auth.state}`}>
      <div className="machine-auth-head">
        <span className={`machine-dot is-${authTone(auth)}`} />
        <div className="machine-auth-name">
          <span className="meta machine-auth-state" title={auth.state === "signed-out" ? auth.why : undefined}>
            {authLine(auth)}
          </span>
        </div>
        {auth.tokenHint && actions.token && !signedIn && auth.state !== "missing" && auth.state !== "waiting" && !showToken && (
          <button type="button" className="button small quiet" onClick={() => setShowToken(true)} title={`Set a ${auth.label} token instead of signing in`}>
            Use a token
          </button>
        )}
        {auth.state === "missing" && auth.installable && actions.install && (
          <button type="button" className="button small primary" onClick={() => act(actions.install!(auth.tool))}>
            {auth.outdated ? "Update" : auth.error ? "Install again" : "Install"}
          </button>
        )}
        {auth.state === "waiting" ? (
          <button type="button" className="button small quiet" onClick={() => act(actions.cancel(auth.tool))}>
            Cancel
          </button>
        ) : (
          auth.state !== "missing" &&
          auth.state !== "installing" &&
          auth.state !== "unknown" &&
          !auth.signInHint && (
            <button type="button" className={`button small ${signedIn ? "quiet" : auth.installed ? "primary" : ""}`} onClick={() => act(actions.start(auth.tool))}>
              {signedIn ? "Sign in again" : "Sign in"}
            </button>
          )
        )}
      </div>
      {auth.signInHint && auth.state !== "missing" && auth.state !== "unknown" && <p className="meta machine-auth-body">{auth.signInHint}</p>}
      {auth.state === "missing" && !auth.error && (
        <p className="meta machine-auth-body">
          {auth.installable && actions.install ? `${auth.label} is not on ${actions.where}. Install it here, then sign in.` : `${auth.label} is not on ${actions.where}; install it there yourself, then check again.`}
        </p>
      )}
      {auth.state === "installing" && (
        <div className="machine-auth-body">
          <p className="meta setup-done">
            <LoaderCircle size={12} className="spin" /> Installing {auth.label} on {actions.where}…
          </p>
          {(auth.installLog?.length ?? 0) > 0 && <pre className="machine-log">{auth.installLog!.join("\n")}</pre>}
        </div>
      )}
      {auth.state === "missing" && auth.error && (
        <div className="machine-auth-body">
          <p className="machine-error">{auth.error}</p>
          {(auth.installLog?.length ?? 0) > 0 && <pre className="machine-log">{auth.installLog!.join("\n")}</pre>}
        </div>
      )}
      {auth.installed && auth.state === "signed-out" && <p className="machine-notice machine-auth-body">{auth.label} is installed on {actions.where}. Sign in to finish.</p>}
      {auth.state === "waiting" && !auth.url && (
        <p className="meta machine-auth-body">
          <LoaderCircle size={12} className="spin" /> Starting the sign-in on {actions.where}…
        </p>
      )}
      {auth.state === "waiting" && auth.url && (
        <div className="machine-auth-body">
          <ol className="machine-auth-steps">
            <li>
              Open{" "}
              <a href={auth.url} target="_blank" rel="noreferrer noopener" className="machine-link">
                {auth.url.length > 60 ? `${new URL(auth.url).host}/…` : auth.url}
                <ExternalLink size={11} />
              </a>
            </li>
            {auth.code && (
              <li>
                Enter <code className="machine-code">{auth.code}</code> <CopyButton text={auth.code} />
              </li>
            )}
            {auth.tool === "claude" && <li>Approve, then paste the code the page shows:</li>}
          </ol>
          {auth.tool === "claude" && (
            <form
              className="machine-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void actions.code(auth.tool, code).then((r) => {
                  if (r) setError(r.error);
                  else setCode("");
                  refresh();
                });
              }}
            >
              <input className="machine-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code from the sign-in page" autoComplete="off" spellCheck={false} />
              <button type="submit" className="button small primary" disabled={!code.trim()}>
                Submit
              </button>
            </form>
          )}
          {auth.tool !== "claude" && <p className="meta">It finishes here on its own once you approve.</p>}
        </div>
      )}
      {auth.state === "failed" && auth.error && <p className="machine-error machine-auth-body">{auth.error}</p>}
      {auth.tokenHint && actions.token && showToken && (
        <div className="machine-auth-body">
          <form
            className="machine-inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void actions.token?.(auth.tool, token).then((r) => {
                if (r) setError(r.error);
                else {
                  setToken("");
                  setShowToken(false);
                }
                refresh();
              });
            }}
          >
            <input className="machine-input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={auth.tokenHint ?? ""} autoComplete="off" autoFocus />
            <button type="submit" className="button small primary" disabled={!token.trim()}>
              Save
            </button>
            <button type="button" className="button small quiet" onClick={() => setShowToken(false)}>
              Cancel
            </button>
          </form>
        </div>
      )}
      {error && <p className="machine-error machine-auth-body">{error}</p>}
    </li>
  );
}

/**
 * What the side panel shows: the main column gives each part of a machine in a line or a row, and
 * the side panel holds its detail: setup's steps, a sign-in, the picked coding agent, a workspace
 * to manage or adding one, a forwarded port or forwarding one, the home.
 */
type Side =
  | { kind: "agent" }
  | { kind: "setup" }
  | { kind: "signin"; tool: string }
  | { kind: "workspace"; id: string }
  | { kind: "add" }
  | { kind: "port"; id: string }
  | { kind: "add-port" }
  | { kind: "home" };

/** The side panel's choice, and after adding, the new workspace picked once it shows in the list. */
function useSide(list: WorkspaceRow[] | null) {
  const [side, setSide] = useState<Side>({ kind: "agent" });
  const [before, setBefore] = useState<string[] | null>(null);
  useEffect(() => {
    if (!before || !list) return;
    const fresh = list.find((w) => !before.includes(w.id));
    if (fresh) {
      setBefore(null);
      setSide({ kind: "workspace", id: fresh.id });
    }
  }, [list, before]);
  // A workspace that is gone (forgotten elsewhere) gives the panel back to the agent.
  useEffect(() => {
    if (side.kind === "workspace" && list && !list.some((w) => w.id === side.id)) setSide({ kind: "agent" });
  }, [list, side]);
  return { side, setSide, added: () => setBefore((list ?? []).map((w) => w.id)) };
}

function SideFor({ side, ctl, onSide, added, agent }: { side: Side; ctl: WorkspaceCtl; onSide: (s: Side) => void; added: () => void; agent: React.ReactNode }) {
  if (side.kind === "add") return <AddWorkspacePanel ctl={ctl} onAdded={added} />;
  const row = side.kind === "workspace" ? ctl.list?.find((w) => w.id === side.id) : undefined;
  if (row) return <WorkspacePanel key={row.id} ctl={ctl} row={row} onGone={() => (onSide({ kind: "agent" }), ctl.refresh())} />;
  return <>{agent}</>;
}

/**
 * The workspaces jin can install: a button each, or a field and a button for one installed
 * from something the user names (a repo to clone).
 */
export function InstallOptions({ providers, disabled, onInstall }: { providers: WorkspaceProviderView[]; disabled?: boolean; onInstall: (provider: string, source?: string) => void }) {
  const [sources, setSources] = useState<Record<string, string>>({});
  return (
    <>
      {providers
        .filter((p) => p.installsTo)
        .map((p) =>
          p.source ? (
            <form
              key={p.id}
              className="machine-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                onInstall(p.id, sources[p.id]?.trim());
              }}
            >
              <input className="machine-input" value={sources[p.id] ?? ""} onChange={(e) => setSources((s) => ({ ...s, [p.id]: e.target.value }))} placeholder={`${p.label}: ${p.source.hint}`} aria-label={p.source.label} spellCheck={false} />
              <button type="submit" className="button small" disabled={disabled || !sources[p.id]?.trim()} title={`Clones it into ${p.installsTo}/<name> and uses it`}>
                Clone
              </button>
            </form>
          ) : (
            <div key={p.id} className="machine-workspace-actions">
              <button type="button" className="button small" disabled={disabled} onClick={() => onInstall(p.id)}>
                Install {p.label} into {p.installsTo}
              </button>
              <span className="meta">{p.description}</span>
            </div>
          ),
        )}
    </>
  );
}

/** What moved with the home, in a line. */
const movedLine = (m: HomeMoved) =>
  m.lost ? "the old home was gone: nothing moved; this machine went on with what it held" : [`${m.sessions} chat${m.sessions === 1 ? "" : "s"}${m.transcripts ? ` (${m.transcripts} keep Claude's memory)` : ""}`, `${m.feed} desk item${m.feed === 1 ? "" : "s"}`, `${m.docs} doc${m.docs === 1 ? "" : "s"}`, `${m.memory} memor${m.memory === 1 ? "y" : "ies"}`, `${m.files} settings file${m.files === 1 ? "" : "s"}`].join(", ");

/**
 * Using a machine as jin's always-on home (the hub). Switching moves everything the home holds
 * from where it is now (the old home, or this machine); stopping brings it back here.
 */
/** The main column's line for the home: what it means here; picking it opens it in the side panel. */
function HomeRow({ machine, picked, onPick }: { machine: Machine; picked: boolean; onPick: () => void }) {
  return (
    <section className="md-card">
      <button type="button" className={`md-card-head ${picked ? "is-picked" : ""}`} onClick={onPick} aria-pressed={picked}>
        <h3>Home</h3>
        <span className="meta">{machine.home ? "jin's always-on home; this machine is attached to it" : "run jin's main daemon here, always on"}</span>
        <ChevronRight size={13} className="md-card-chevron" aria-hidden />
      </button>
    </section>
  );
}

/** The home in the side panel: making this machine the home, or, once it is, its key and connections, and bringing the home back. */
function HomePanel({ machine, current, refresh }: { machine: Machine; current: string; refresh: () => void }) {
  const router = useRouter();
  const [hub, setHubView] = useState<HubView | null>(null);
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [moved, setMoved] = useState<HomeMoved | null>(null);
  const [busy, setBusy] = useState<"switch" | "stop" | "hub" | null>(null);
  const [armed, setArmed] = useState<"switch" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(what: NonNullable<typeof busy>, p: Promise<T | { error: string }>, done: (v: T) => void) => {
    setBusy(what);
    setError(null);
    const r = await p;
    setBusy(null);
    if (r && typeof r === "object" && "error" in r) setError((r as { error: string }).error);
    else done(r as T);
    refresh();
    router.refresh();
  };
  const last = moved ?? machine.lastMove?.moved ?? null;
  // The hub setting, and which machines the home reaches (asked again while the panel is open).
  useEffect(() => {
    if (!machine.home) return;
    let live = true;
    const load = () => void getHub(machine.id).then((r) => live && !("error" in r) && setHubView(r));
    load();
    const t = setInterval(load, 10_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [machine.id, machine.home]);
  if (!machine.home) {
    return (
      <SidePanel
        title="Home"
        meta={`run jin's main daemon on ${machine.label}, always on`}
        actions={
          <button
            type="button"
            className={`button small ${armed === "switch" ? "primary" : ""}`}
            disabled={busy !== null || !machine.connected}
            onClick={() => (armed === "switch" ? (setArmed(null), void run("switch", setMachineHome(machine.id, true), (r) => setMoved(r.moved))) : setArmed("switch"))}
          >
            {busy === "switch" ? (
              <>
                <LoaderCircle size={12} className="spin" /> Moving the home…
              </>
            ) : armed === "switch" ? (
              `Make ${machine.label} the home`
            ) : (
              "Use as home"
            )}
          </button>
        }
      >
        <div className="home-panel-body">
          {armed === "switch" && (
            <p className="machine-notice">
              Your chats, the desk, docs, memory and their settings move from {current} to {machine.label}, and the app switches to it. {current === "this machine" ? "This machine" : current} stops running the desk. Click again to confirm.
            </p>
          )}
          {busy === "switch" && <p className="meta">Moving everything from {current}; this can take a minute with long chats.</p>}
          <p className="meta">
            jin&apos;s chat, the desks, the feed, docs and approvals move to {machine.label} and keep going while this machine sleeps. This machine stays one of its machines: its tasks and Claude
            Code sessions run here, and the app keeps working from here.
          </p>
          {error && <p className="machine-error">{error}</p>}
        </div>
      </SidePanel>
    );
  }
  return (
    <SidePanel
      title="Home"
      badge={<span className="machine-pill is-home">home</span>}
      meta="jin's always-on home; this machine is attached to it"
      actions={
        <button
          type="button"
          className={`button small quiet ${armed === "stop" ? "is-armed" : ""}`}
          disabled={busy !== null}
          onClick={() => (armed === "stop" ? (setArmed(null), void run("stop", setMachineHome(machine.id, false, !machine.connected), () => {})) : setArmed("stop"))}
          title="Bring the home back to this machine"
        >
          {busy === "stop" ? <LoaderCircle size={12} className="spin" /> : null} {armed === "stop" ? "Click again to bring it here" : "Stop"}
        </button>
      }
    >
      {armed === "stop" &&
        (machine.connected ? (
          <p className="machine-notice">Your chats, the desk, docs and memory move back to this machine, and {machine.label} stops running the desk.</p>
        ) : (
          <p className="machine-notice is-danger">{machine.label} is not answering: this machine goes on as the home with what it still holds (from when {machine.label} became the home). What {machine.label} gathered since is not brought back. Click again to go on without it.</p>
        ))}
      <section className="md-card">
      <ul className="home-steps">
        <li className="home-step">
          <span className="home-step-icon">{last ? <Check size={14} className="step-done" /> : <Circle size={14} className="step-pending" />}</span>
          <div className="home-step-text">
            <span>{last ? `Moved here${machine.lastMove ? ` from ${machine.lastMove.from}` : ""}` : "Chats and the desk live here"}</span>
            <span className="meta">{last ? movedLine(last) : "moved over when it became the home"}</span>
          </div>
          {last?.needs?.includes("composio") && (
            <div className="home-step-detail">
              <p className="machine-notice">
                Sign in to Composio on the <Link href="/live">Live</Link> page: the desk&apos;s Slack, Linear, Notion and Gmail events wait until then, and pick up where the old home left off.
              </p>
            </div>
          )}
        </li>
        <li className="home-step">
          <span className="home-step-icon">{hub?.on ? <Check size={14} className="step-done" /> : <Circle size={14} className="step-pending" />}</span>
          <div className="home-step-text">
            <span>Reach your machines</span>
            <span className="meta">
              {hub?.on ? `${hub.machines.filter((m) => m.reached).length} of ${hub.machines.length} reached from ${machine.label}` : `from ${machine.label}, while this machine sleeps`}
            </span>
          </div>
          <button
            type="button"
            className={`button small${hub?.on ? " quiet" : ""}`}
            disabled={busy !== null || !hub}
            onClick={() => void run("hub", setHub(machine.id, !hub?.on), (r) => setHubView(r))}
            title={hub?.on ? `Take ${machine.label}'s key off your machines` : `Put ${machine.label}'s own key on your machines`}
          >
            {busy === "hub" ? <LoaderCircle size={12} className="spin" /> : null} {hub?.on ? "Turn off" : "Turn on"}
          </button>
          <div className="home-step-detail">
            <p className="meta">
              {hub?.on
                ? `New machines get ${machine.label}'s key too; removing one takes it off. If ${machine.label} were compromised, they would be: turning this off takes the key off every machine.`
                : `${machine.label} gets its own key, put on each machine (no forwarding, labelled jin-hub) and on every one you add. The machines cannot reach each other; if ${machine.label} were compromised, they would be.`}
            </p>
            {hub?.on && (
              <ul className="hub-machines">
                {hub.machines.map((m) => (
                  <li key={m.id} className="hub-machine">
                    <span className={`machine-dot ${m.reached ? "is-ok" : m.error ? "is-bad" : "is-busy"}`} />
                    <span className="hub-machine-name">{m.label}</span>
                    <span className={m.error ? "machine-error hub-machine-state" : "meta hub-machine-state"}>
                      {m.reached ? `reached by ${machine.label}` : (m.error ?? "connecting…")}
                      {m.via ? ` · ${m.via}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </li>
        <WebStep machine={machine} enrolled={enrolled} refresh={refresh} />
        <LoginStep machine={machine} onStatus={setEnrolled} />
      </ul>
      </section>
      {error && <p className="machine-error">{error}</p>}
    </SidePanel>
  );
}

/**
 * Reach from web: jin opened at an address of yours (a domain name), from any device. jin's web app
 * then runs on the home, on its loopback, and answers only that address; you point the address there.
 */
function WebStep({ machine, enrolled, refresh }: { machine: Machine; enrolled: boolean | null; refresh: () => void }) {
  const { web, webStep: step } = machine;
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = step?.state === "running";
  const on = Boolean(web?.since) && !working;
  const save = async (address: string | null) => {
    setBusy(true);
    setError(null);
    const r = await setWeb(machine.id, address);
    setBusy(false);
    if ("error" in r) setError(r.error);
    else setTyped(null);
    refresh();
  };
  const editing = !web || typed !== null;
  const failure = error ?? (web && !web.since && !working ? (step?.error ?? "It did not finish setting up.") : null);
  return (
    <li className="home-step">
      <span className="home-step-icon">{on ? <Check size={14} className="step-done" /> : <Circle size={14} className="step-pending" />}</span>
      <div className="home-step-text">
        <span>Reach from web</span>
        <span className="meta">{working ? (step.log.at(-1) ?? "starting") : on ? `https://${web!.host}` : `open jin at an address of yours, from any device`}</span>
      </div>
      {working ? (
        <LoaderCircle size={14} className="spin" aria-label="Setting up" />
      ) : web ? (
        <span className="web-actions">
          {!editing && (
            <button type="button" className="button small quiet" disabled={busy} onClick={() => setTyped(web.host)} title="Give jin another address">
              Change
            </button>
          )}
          <button type="button" className="button small quiet" disabled={busy} onClick={() => void save(null)} title={`Stop jin's web app on ${machine.label}`}>
            {busy && typed === null ? <LoaderCircle size={12} className="spin" /> : null} Turn off
          </button>
        </span>
      ) : null}
      <div className="home-step-detail">
        {editing && !working && (
          <form
            className="web-address"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed?.trim()) void save(typed);
            }}
          >
            <input className="machine-input" aria-label="The address jin is reached at" placeholder="jin.example.com" value={typed ?? ""} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy} />
            <button type="submit" className="button small" disabled={busy || !typed?.trim() || !machine.connected}>
              {busy ? <LoaderCircle size={12} className="spin" /> : null} {web ? "Save" : "Turn on"}
            </button>
            {web && (
              <button type="button" className="button small quiet" disabled={busy} onClick={() => setTyped(null)}>
                Cancel
              </button>
            )}
          </form>
        )}
        {failure && <p className="machine-error web-error">{failure}</p>}
        {web && !web.since && !working && !editing && (
          <div>
            <button type="button" className="button small" disabled={busy} onClick={() => void save(web.host)}>
              Try again
            </button>
          </div>
        )}
        {on && (
          <>
            <p className="meta">
              Point {web!.host} at this address on {machine.label}, with a Cloudflare Tunnel or another https proxy running there. Only that name is answered.
            </p>
            <div className="home-key">
              <code className="home-key-text">{`http://127.0.0.1:${web!.port}`}</code>
              <CopyButton text={`http://127.0.0.1:${web!.port}`} />
            </div>
          </>
        )}
        {web && enrolled === false && <p className="machine-notice">Claim the sign-in below: until then, jin opens for nobody at {web.host}.</p>}
        {!web && <p className="meta">jin&apos;s web app then runs on {machine.label} and answers only that address. Whoever signs in can do all you can here, so a sign-in is always asked for.</p>}
      </div>
    </li>
  );
}

/** Open a page in your browser: from the desktop window through the app (it is not a browser), else a new tab. */
function openOutside(url: string) {
  const host = (window as { __electrobunSendToHost?: (m: unknown) => void }).__electrobunSendToHost;
  if (host) host({ type: "jin:open-external", url });
  else window.open(url, "_blank", "noopener");
}

/**
 * The sign-in for jin opened from another device (at the home's address): your password and a code
 * from your authenticator. Claimed at that address (/claim): a browser asks, and you approve it
 * here, where the same two words show. Here too: how it stands, the devices signed in, signing
 * them out, and turning it off.
 */
function LoginStep({ machine, onStatus }: { machine: Machine; onStatus: (ready: boolean) => void }) {
  const home = machine.label;
  const [status, setStatus] = useState<LoginStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState<"off" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => void loginStatus().then((r) => ("error" in r ? setError(r.error) : (setStatus(r), onStatus(r.enrolled && r.hasPassword)))), [onStatus]);
  const ready = Boolean(status?.enrolled && status.hasPassword);
  // Devices sign in and claims come in elsewhere while this is open: asked again every few seconds.
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  const run = async <T,>(p: Promise<T | { error: string }>, done: (v: T) => void) => {
    setBusy(true);
    setError(null);
    setArmed(null);
    const r = await p;
    setBusy(false);
    if (r && typeof r === "object" && "error" in r) setError((r as { error: string }).error);
    else done(r as T);
    load();
  };
  const webReady = Boolean(machine.web?.since);
  const claim = () => openOutside(`https://${machine.web!.host}/claim`);
  return (
    <li className="home-step">
      <span className="home-step-icon">{ready ? <Check size={14} className="step-done" /> : <Circle size={14} className="step-pending" />}</span>
      <div className="home-step-text">
        <span>Sign-in from other devices</span>
        <span className="meta">
          {ready
            ? `your password and a code · ${status!.devices.length} device${status!.devices.length === 1 ? "" : "s"} signed in · ${status!.recoveryLeft} recovery code${status!.recoveryLeft === 1 ? "" : "s"} left`
            : status?.enrolled
              ? "no password yet: until it has one, no device signs in"
              : `claim it: your password and an authenticator`}
        </span>
      </div>
      {!ready && (
        <button type="button" className="button small" disabled={busy || !webReady || !machine.connected} onClick={claim} title={webReady ? `Open ${machine.web!.host}/claim: set the password and the authenticator there, and approve it here` : "Turn on Reach from web first"}>
          {busy ? <LoaderCircle size={12} className="spin" /> : null} Claim
        </button>
      )}
      <div className="home-step-detail">
        {!webReady && !ready && <p className="meta">Turn on Reach from web first: the sign-in is claimed at {home}&apos;s address.</p>}
        {(status?.claims ?? []).map((c) => (
          <div key={c.id} className="machine-notice claim-ask">
            <span>
              {c.device}
              {c.source ? `, from ${c.source},` : ""} asks to claim the sign-in. Approve it only if that browser shows <b>{c.words}</b>.
            </span>
            <span className="claim-ask-actions">
              <button type="button" className="button small quiet" disabled={busy} onClick={() => void run(decideClaim(c.id, false), () => {})}>
                Deny
              </button>
              <button type="button" className="button small primary" disabled={busy} onClick={() => void run(decideClaim(c.id, true), () => {})}>
                Approve
              </button>
            </span>
          </div>
        ))}
        {ready && status && (
          <>
            {status.lockedUntil && <p className="machine-notice">Locked for every device after wrong codes (given with the right password) until {new Date(status.lockedUntil).toLocaleTimeString()}. If that was not you, change the password.</p>}
            {status.devices.length > 0 && (
              <ul className="hub-machines">
                {status.devices.map((d) => (
                  <li key={d.id} className="hub-machine">
                    <span className="machine-dot is-ok" />
                    <span className="hub-machine-name">{/iPhone|Android|Mobile/i.test(d.agent) ? "Phone" : "Browser"}</span>
                    <span className="meta hub-machine-state">since {new Date(d.createdAt).toLocaleDateString()}</span>
                    <button type="button" className="button small quiet" disabled={busy} onClick={() => void run(signOutDevice(d.id), () => {})} title="This device signs in again">
                      Sign out
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="login-actions">
              <button type="button" className="button small quiet" disabled={busy || !status.devices.length} onClick={() => void run(signOutEverywhere(), () => {})}>
                Sign out everywhere
              </button>
              <button type="button" className="button small quiet" disabled={busy || !webReady || !machine.connected} onClick={claim} title={`A new password, or a new authenticator: at ${machine.web?.host ?? "its address"}/claim, approved here`}>
                Change…
              </button>
              <button type="button" className={`button small quiet ${armed === "off" ? "is-armed" : ""}`} disabled={busy} onClick={() => (armed === "off" ? void run(turnOffLogin(), () => {}) : setArmed("off"))} title={`Then jin on ${home} does not open on another device at all`}>
                {armed === "off" ? "Click again to turn off" : "Turn off"}
              </button>
            </div>
          </>
        )}
        {error && <p className="machine-error">{error}</p>}
      </div>
    </li>
  );
}

/**
 * A machine's name, with a pencil to rename it in place (Enter saves, Escape cancels). Empty goes
 * back to `fallback` where that is allowed (this machine); the daemon says when it is not.
 */
function MachineName({ name, fallback, save }: { name: string | null; fallback: string; save: (name: string | null) => Promise<{ error?: string }> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editing)
    return (
      <>
        <h2>{name ?? fallback}</h2>
        <button type="button" className="button small quiet icon-only" onClick={() => (setValue(name ?? ""), setError(null), setEditing(true))} title="Rename" aria-label="Rename">
          <Pencil size={12} />
        </button>
      </>
    );
  const submit = async () => {
    const next = value.trim() || null;
    if (next === name) return setEditing(false);
    setBusy(true);
    const r = await save(next);
    setBusy(false);
    if (r.error) return setError(r.error);
    setEditing(false);
  };
  return (
    <form
      className="md-rename"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input className="machine-input" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setEditing(false)} placeholder={fallback} maxLength={40} autoFocus spellCheck={false} aria-label="Name" />
      <button type="submit" className="button small" disabled={busy}>
        Save
      </button>
      {error && <span className="machine-error">{error}</span>}
    </form>
  );
}

function MachineDetail({ initial, onRemoved, homeLabel }: { initial: Machine; onRemoved: () => void; homeLabel: string }) {
  const router = useRouter();
  const [m, setM] = useState(initial);
  const refresh = () => void getMachine(m.id).then(setM, () => {});
  useEffect(() => setM(initial), [initial]);
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id]);
  const confirm = useArmedConfirm();
  const remove = { armed: confirm.armed === "forget", onClick: () => confirm.ask("forget") && void removeMachine(m.id).then(onRemoved) };
  const [isolating, setIsolating] = useState(false);
  const [isolateError, setIsolateError] = useState<string | null>(null);
  const isolate = {
    armed: confirm.armed === "isolate",
    onClick: () => {
      if (!confirm.ask("isolate")) return;
      setIsolating(true);
      setIsolateError(null);
      void isolateMachine(m.id).then((r) => {
        setIsolating(false);
        if ("error" in r) setIsolateError(r.error);
        else setM(r);
      });
    },
  };
  const clear = {
    armed: confirm.armed === "clear",
    onClick: () => {
      if (!confirm.ask("clear")) return;
      void clearMachineIsolation(m.id).then((r) => (r === null ? onRemoved() : "error" in r ? setIsolateError(r.error) : setM(r)));
    },
  };
  const state = machineState(m);
  const ready = m.steps.every((s) => s.state === "done");
  const ag = useMachineAgents(m.id, ready && m.connected);
  const signInActions: SignInActions = {
    where: m.label,
    start: (t) => startMachineSignIn(m.id, t),
    cancel: (t) => cancelMachineSignIn(m.id, t),
    code: (t, c) => submitMachineSignInCode(m.id, t, c),
    token: (tool, tok) => setMachineToolToken(m.id, tool, tok),
    install: (t) => installMachineTool(m.id, t),
  };
  const doneSteps = m.steps.filter((x) => x.state === "done").length;
  const setupLine = ready ? "done" : m.busy ? `step ${Math.min(doneSteps + 1, m.steps.length)} of ${m.steps.length}` : m.steps.some((x) => x.state === "failed") ? "stopped" : `${doneSteps} of ${m.steps.length}`;
  const tunnelPort = m.localPort ? `127.0.0.1:${m.localPort}` : null;
  const ws = useWorkspaceList(m.id, ready && m.connected, `${m.workspace}:${m.workspaceStep?.state}`);
  const ctl: WorkspaceCtl = {
    machine: m.id,
    where: m.label,
    list: ws.list,
    candidates: m.workspaceCandidates,
    providers: m.providers,
    step: m.workspaceStep,
    busy: m.busy,
    use: (provider, path) => setupMachineWorkspace(m.id, { provider, path }),
    install: (provider, source) => setupMachineWorkspace(m.id, { provider, source }),
    detect: () => void detectMachineWorkspaces(m.id).then(refresh),
    refresh: () => (refresh(), ws.reload()),
  };
  const { side, setSide, added } = useSide(ws.list);
  const forwards = m.forwards ?? [];
  const picked = side.kind === "port" ? forwards.find((f) => f.id === side.id) : undefined;
  const portSide =
    side.kind === "add-port" ? (
      <AddPortPanel machine={m.id} where={m.label} forwards={forwards} onAdded={(f) => (setM((x) => ({ ...x, forwards: [...(x.forwards ?? []).filter((y) => y.id !== f.id), f].sort((p, q) => p.remotePort - q.remotePort) })), setSide({ kind: "port", id: f.id }))} />
    ) : picked ? (
      <PortPanel key={picked.id} machine={m.id} where={m.label} forward={picked} onGone={() => (setSide({ kind: "agent" }), refresh())} />
    ) : null;
  const signIn = side.kind === "signin" ? m.auth.find((a) => a.tool === side.tool) : undefined;
  // Until setup is done, its steps are the side panel.
  const panel =
    !ready || side.kind === "setup" ? (
      <SidePanel title="Setup" meta={`jin on ${m.label}: ${setupLine}`}>
        <section className="md-card">
          <div className="md-card-body">
            <Steps steps={m.steps} />
          </div>
        </section>
      </SidePanel>
    ) : signIn ? (
      <SignInPanel actions={signInActions} auth={signIn} refresh={refresh} />
    ) : side.kind === "home" ? (
      <HomePanel machine={m} current={homeLabel} refresh={refresh} />
    ) : (
      (portSide ?? <SideFor side={side} ctl={ctl} onSide={setSide} added={added} agent={<AgentSide ag={ag} machine={m.id} name={m.label} />} />)
    );
  return (
    <div className="machine-page">
    <article className="machine-detail">
      <header className="md-head">
        <span className="md-icon">
          <Server size={16} />
        </span>
        <div className="md-title">
          <div className="md-name">
            <MachineName name={m.label} fallback={m.id} save={(n) => renameMachine(m.id, n).then((r) => (refresh(), router.refresh(), r))} />
            <span className={`machine-pill is-${state.tone}`}>{state.label}</span>
            {m.home && <span className="machine-pill is-home">home</span>}
          </div>
          <span className="meta">ssh {m.host}</span>
        </div>
        <div className="md-actions">
          {m.isolated ? (
            <button type="button" className={`button small ${clear.armed ? "is-armed" : ""}`} onClick={clear.onClick} title="Only once you have checked or rebuilt it">
              <ShieldCheck size={12} /> {clear.armed ? "Click again to clear" : "Clear isolation"}
            </button>
          ) : (
            <>
              <button type="button" className="button small" disabled={m.busy} onClick={() => void rerunMachineSetup(m.id).then(refresh)} title="Runs every step again; also updates jin there to this jin's commit">
                <RefreshCw size={12} /> {ready ? "Update jin" : "Retry setup"}
              </button>
              <button type="button" className={`button small quiet ${isolate.armed ? "is-armed" : ""}`} disabled={isolating} onClick={isolate.onClick} title={`Think ${m.label} is compromised? Cut it off: its access revoked, nothing asked of it until you clear it`} aria-label={`Isolate ${m.label}`}>
                {isolating ? <LoaderCircle size={12} className="spin" /> : <ShieldAlert size={12} />} {isolate.armed ? "Click again to isolate" : "Isolate"}
              </button>
            </>
          )}
          <button type="button" className={`button small quiet icon-only ${remove.armed ? "is-armed" : ""}`} onClick={remove.onClick} title={remove.armed ? "Click again: stop jin there and forget this machine" : "Forget this machine"} aria-label="Forget this machine">
            <Trash2 size={13} />
          </button>
        </div>
      </header>
      {remove.armed && <p className="machine-notice is-danger">Click the bin again to stop jin on {m.label} and forget it. Its files stay in ~/.jin there.</p>}
      {isolate.armed && (
        <p className="machine-notice is-danger">
          {m.home
            ? `Isolate ${m.label}: the hub is turned off (its key comes off every machine), this machine stops connecting to it, and jin's chats, desk and docs there are out of reach until you clear it.`
            : `Isolate ${m.label}: its tunnel closes and stays closed, the home's access to it is revoked, and jin's daemon there is stopped.`}{" "}
          Click again to confirm.
        </p>
      )}
      {isolateError && <p className="machine-error">{isolateError}</p>}
      {m.isolated && (
        <section className="md-card isolated-card">
          <div className="md-card-head">
            <h3>
              <ShieldAlert size={13} /> Isolated
            </h3>
            <span className="meta">since {new Date(m.isolated).toLocaleString()}; nothing is asked of it until you clear it</span>
          </div>
          <div className="md-card-body">
            <p className="meta">Whoever has {m.label} may have copied what it was signed in to. Revoke these where they are managed (signing out on {m.label} does not revoke them):</p>
            <ul className="revoke-list">
              {(m.revoke ?? []).map((r) => (
                <li key={r.tool} className="revoke-row">
                  <span className="revoke-name">
                    {r.label}
                    {r.account ? <span className="meta"> · {r.account}</span> : null}
                  </span>
                  <span className="meta revoke-how">{r.how}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {m.outdated && !m.busy && (
        <p className="machine-notice">
          {m.label} runs jin {m.version}; this machine runs a newer one. <strong>Update jin</strong> copies it over and restarts it (Claude Code sessions there resume).
        </p>
      )}

      {ready && (
        <dl className="md-facts">
          <div>
            <dt>System</dt>
            <dd title={m.system ?? undefined}>{m.system ?? "—"}</dd>
          </div>
          <div>
            <dt>jin</dt>
            <dd className="mono" title={m.version ?? undefined}>
              {m.version ?? "—"}
            </dd>
          </div>
          <div>
            <dt>Tunnel</dt>
            <dd>
              <span className={`machine-dot is-${m.tunnel === "up" ? "ok" : m.tunnel === "connecting" ? "busy" : "bad"}`} /> {m.tunnel === "up" ? tunnelPort : m.tunnel}
            </dd>
          </div>
          <div>
            <dt>Workspace</dt>
            <dd className="md-ellipsis" title={m.workspace ?? undefined}>
              {m.workspace ?? "none yet"}
            </dd>
          </div>
        </dl>
      )}

      <section className="md-card">
        <button type="button" className={`md-card-head ${!ready || side.kind === "setup" ? "is-picked" : ""}`} onClick={() => setSide({ kind: "setup" })} aria-pressed={!ready || side.kind === "setup"}>
          <h3>Setup</h3>
          <span className="meta">{setupLine}</span>
          <ChevronRight size={13} className="md-card-chevron" aria-hidden />
        </button>
      </section>

      {ready && (
        <>
          <SignInList auths={m.auth} meta={`run on ${m.label}; no credentials are copied`} checking={m.checkingAuth} onCheck={() => void checkMachineAuth(m.id).then(refresh)} picked={signIn?.tool ?? null} onPick={(tool) => setSide({ kind: "signin", tool })} />
          <WorkspaceList ctl={ctl} picked={side.kind === "workspace" ? side.id : null} adding={side.kind === "add"} onPick={(id) => setSide({ kind: "workspace", id })} onAdd={() => (setSide({ kind: "add" }), ctl.detect?.())} onStep={() => setSide({ kind: "add" })} />
          {!m.attached && <PortList where={m.label} forwards={forwards} picked={side.kind === "port" ? side.id : null} adding={side.kind === "add-port"} onPick={(id) => setSide({ kind: "port", id })} onAdd={() => setSide({ kind: "add-port" })} />}
          <AgentSelector agents={ag.agents} error={ag.error} pick={side.kind === "agent" ? ag.pick : null} onPick={(id) => (ag.setPick(id), setSide({ kind: "agent" }))} name={m.label} />
          <HomeRow machine={m} picked={side.kind === "home"} onPick={() => setSide({ kind: "home" })} />
        </>
      )}
    </article>
    {/* Beside it on a wide screen: the detail of what is picked in the main column. */}
    {panel}
    </div>
  );
}

/** The side panel for a machine's page: the agent picked in its main column, configured. */
function AgentSide({ ag, machine, name }: { ag: ReturnType<typeof useMachineAgents>; machine: string; name: string }) {
  const agent = ag.agents?.agents.find((a) => a.id === ag.pick);
  if (!agent || !ag.agents)
    return (
      <SidePanel title="Coding agent" meta={ag.error ? `could not read ${name}'s agents` : `looking for agents on ${name}…`}>
        {ag.error && <p className="machine-error">{ag.error}</p>}
      </SidePanel>
    );
  return <AgentPanel agent={agent} isDefault={ag.agents.default === agent.id} machine={machine} name={name} makeDefault={ag.makeDefault} />;
}

const localSignIns: SignInActions = { where: "this machine", start: startSetupSignIn, cancel: cancelSetupSignIn, code: submitSetupSignInCode, install: installSetupTool };

/** This machine, laid out as a remote machine is: what it is, its sign-ins and workspaces, and its coding agents beside them. */
/**
 * This machine's line for the home: where jin's home is now. Another machine (always on), with
 * bringing it back here; or this machine, with the machines that could take it over.
 */
function LocalHomeRow({ home, picked, onPick }: { home: Machine | null; picked: boolean; onPick: () => void }) {
  return (
    <section className="md-card">
      <button type="button" className={`md-card-head ${picked ? "is-picked" : ""}`} onClick={onPick} aria-pressed={picked}>
        <h3>Home</h3>
        <span className="meta">{home ? (home.connected ? `${home.label} is jin's home (always on)` : `${home.label}, jin's home, is not answering`) : "this machine is jin's home"}</span>
        <ChevronRight size={13} className="md-card-chevron" aria-hidden />
      </button>
    </section>
  );
}

/** The home, seen from this machine: bring it back here from another machine, or move it to one. */
function LocalHomePanel({ home, machines }: { home: Machine | null; machines: Machine[] }) {
  const router = useRouter();
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The home not answering: moves go on without it (force), with what this machine still holds.
  const gone = Boolean(home && !home.connected);
  const move = async (id: string, on: boolean) => {
    setBusy(true);
    setError(null);
    setArmed(null);
    const r = await setMachineHome(id, on, gone);
    setBusy(false);
    if ("error" in r) setError(r.error);
    router.refresh();
  };
  if (home && gone) {
    const others = machines.filter((m) => m.id !== home.id && !m.attached && !m.isolated && m.connected);
    return (
      <SidePanel title="Home" badge={<span className="machine-pill is-home">{home.label}</span>} meta={`${home.label}, jin's home, is not answering`}>
        <section className="md-card">
          <div className="md-card-body home-panel-body">
            <p className="machine-notice is-danger">
              {home.label} is not answering, so what it holds cannot be moved: your chats, the desk, docs and memory since it became the home. If it comes back, nothing is lost; wait for it if you can.
            </p>
            <p className="meta">If it is gone for good, go on without it: this machine is the home again with what it still holds (from when {home.label} became the home), or another machine takes the home over with that. What {home.label} gathered since is not brought back; its key comes off your exe.dev account.</p>
            <button type="button" className={`button small ${armed === home.id ? "is-armed" : ""}`} disabled={busy} onClick={() => (armed === home.id ? void move(home.id, false) : setArmed(home.id))}>
              {busy ? <LoaderCircle size={12} className="spin" /> : null} {armed === home.id ? `Click again: go on without ${home.label}` : `Make this machine the home without ${home.label}`}
            </button>
            {others.length > 0 && (
              <ul className="hub-machines">
                {others.map((m) => (
                  <li key={m.id} className="hub-machine">
                    <span className="machine-dot is-ok" />
                    <span className="hub-machine-name">{m.label}</span>
                    <button type="button" className={`button small quiet ${armed === m.id ? "is-armed" : ""}`} disabled={busy} onClick={() => (armed === m.id ? void move(m.id, true) : setArmed(m.id))}>
                      {armed === m.id ? "Click again to move it there" : "Use as home"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {error && <p className="machine-error">{error}</p>}
          </div>
        </section>
      </SidePanel>
    );
  }
  if (home) {
    return (
      <SidePanel title="Home" badge={<span className="machine-pill is-home">{home.label}</span>} meta={`jin's always-on home is ${home.label}`}>
        <section className="md-card">
          <div className="md-card-body home-panel-body">
            <p className="meta">
              Your chats, the desk, docs and memory live on {home.label} and keep going while this machine sleeps. Bringing them back here moves all of it to this machine; {home.label} stays one of your machines.
            </p>
            <p className="machine-notice">
              Then: jin on your phone ({home.label}&apos;s address) no longer has your chats, desk or docs; the desk&apos;s events, hooks and anything scheduled run only while this machine is awake; and {home.label}&apos;s sign-in from other devices and its reach to your machines stop mattering until it is the home again.
            </p>
            <button type="button" className={`button small ${armed === home.id ? "is-armed" : ""}`} disabled={busy} onClick={() => (armed === home.id ? void move(home.id, false) : setArmed(home.id))}>
              {busy ? <LoaderCircle size={12} className="spin" /> : null} {armed === home.id ? `Click again: move it all from ${home.label}` : "Bring it back here"}
            </button>
            {busy && <p className="meta">Moving everything back; this can take a minute with long chats.</p>}
            {error && <p className="machine-error">{error}</p>}
          </div>
        </section>
      </SidePanel>
    );
  }
  const candidates = machines.filter((m) => !m.attached && !m.isolated);
  return (
    <SidePanel title="Home" meta="this machine is jin's home">
      <section className="md-card">
        <div className="md-card-body home-panel-body">
          <p className="meta">Your chats, the desk, docs and memory live here, and run only while this machine is awake. Make an always-on machine the home and they keep going while it sleeps (and jin opens on your phone there).</p>
          {candidates.length ? (
            <ul className="hub-machines">
              {candidates.map((m) => (
                <li key={m.id} className="hub-machine">
                  <span className={`machine-dot is-${m.connected ? "ok" : "bad"}`} />
                  <span className="hub-machine-name">{m.label}</span>
                  <span className="meta hub-machine-state">{m.connected ? "connected" : "not connected"}</span>
                  <button type="button" className={`button small quiet ${armed === m.id ? "is-armed" : ""}`} disabled={busy || !m.connected} onClick={() => (armed === m.id ? void move(m.id, true) : setArmed(m.id))}>
                    {armed === m.id ? "Click again to move it" : "Use as home"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="meta">Add a machine (an always-on VM) to make it the home.</p>
          )}
          {busy && <p className="meta">Moving everything; this can take a minute with long chats.</p>}
          {error && <p className="machine-error">{error}</p>}
        </div>
      </section>
    </SidePanel>
  );
}

function LocalMachine({ machines }: { machines: Machine[] }) {
  const router = useRouter();
  const home = machines.find((m) => m.home) ?? null;
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [status, setStatus] = useState<{ version: string | null; system: string | null; name: string | null } | null>(null);
  const refresh = useCallback(() => {
    void getSetup().then((s) => (s && "auth" in s ? setSetup(s) : null));
    void getLocalStatus().then((s) => ("error" in s ? null : setStatus(s)));
  }, []);
  useEffect(() => refresh(), [refresh]);
  // A sign-in in progress reports its link and code as it goes; so do a check and a workspace being installed.
  const waiting = (setup?.auth.some((a) => a.state === "waiting" || a.state === "installing") ?? false) || setup?.checkingAuth || setup?.install?.state === "running";
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [waiting, refresh]);
  const workspace = setup?.workspaces[0]?.root ?? null;
  const ag = useMachineAgents("local");
  const ctl: WorkspaceCtl = {
    machine: "local",
    where: "this machine",
    list: setup ? setup.workspaces : null,
    candidates: setup ? setup.candidates : null,
    providers: setup?.providers ?? [],
    step: setup?.install ?? null,
    busy: false,
    use: (provider, path) => adoptSetupWorkspace(path, provider),
    install: (provider, source) => installSetupWorkspace(provider, source),
    refresh,
  };
  const { side, setSide, added } = useSide(ctl.list);
  const signIn = side.kind === "signin" ? setup?.auth.find((a) => a.tool === side.tool) : undefined;
  return (
    <div className="machine-page">
      <article className="machine-detail">
        <header className="md-head">
          <span className="md-icon">
            <Monitor size={16} />
          </span>
          <div className="md-title">
            <div className="md-name">
              {status ? <MachineName name={status.name} fallback="This machine" save={(n) => nameThisMachine(n).then((r) => (refresh(), router.refresh(), r))} /> : <h2>This machine</h2>}
            </div>
            <span className="meta">{status?.name ? "this machine: " : ""}where this app and its daemon run</span>
          </div>
          <div className="md-actions">
            <button type="button" className="button small" onClick={() => router.push("/setup")}>
              <Wrench size={12} /> Set up jin
            </button>
          </div>
        </header>
        <dl className="md-facts">
          <div>
            <dt>System</dt>
            <dd>{status?.system ?? "—"}</dd>
          </div>
          <div>
            <dt>jin</dt>
            <dd className="mono">{status?.version ?? "—"}</dd>
          </div>
          <div>
            <dt>Daemon</dt>
            <dd>
              <span className={`machine-dot is-${status ? "ok" : "busy"}`} /> {status ? "running here" : "…"}
            </dd>
          </div>
          <div>
            <dt>Workspace</dt>
            <dd className="md-ellipsis" title={workspace ?? undefined}>
              {setup ? (workspace ?? "none yet") : "—"}
            </dd>
          </div>
        </dl>
        <SignInList auths={setup?.auth ?? []} meta="on this machine" checking={setup?.checkingAuth} onCheck={() => void checkSetupAuth().then(refresh)} picked={signIn?.tool ?? null} onPick={(tool) => setSide({ kind: "signin", tool })} />
        <WorkspaceList ctl={ctl} picked={side.kind === "workspace" ? side.id : null} adding={side.kind === "add"} onPick={(id) => setSide({ kind: "workspace", id })} onAdd={() => setSide({ kind: "add" })} onStep={() => setSide({ kind: "add" })} />
        <AgentSelector agents={ag.agents} error={ag.error} pick={side.kind === "agent" ? ag.pick : null} onPick={(id) => (ag.setPick(id), setSide({ kind: "agent" }))} name="this machine" />
        <LocalHomeRow home={home} picked={side.kind === "home"} onPick={() => setSide({ kind: "home" })} />
      </article>
      {signIn ? <SignInPanel actions={localSignIns} auth={signIn} refresh={refresh} /> : side.kind === "home" ? <LocalHomePanel home={home} machines={machines} /> : <SideFor side={side} ctl={ctl} onSide={setSide} added={added} agent={<AgentSide ag={ag} machine="local" name="this machine" />} />}
    </div>
  );
}

/** Remote machines: add one by its ssh host, watch it set up, sign in, and open it. */
export function Machines({ machines, selected, localName }: { machines: Machine[]; selected: string | null; localName: string | null }) {
  const router = useRouter();
  const [host, setHost] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // "local": this machine (its own page: its coding agents and their settings).
  const [pick, setPick] = useState<string | null>(selected ?? machines[0]?.id ?? "local");
  const chosen = machines.find((m) => m.id === pick) ?? null;
  return (
    <div className="machines">
      <header className="pane-header">
        <div className="pane-title">
          <span className="pane-name">Machines</span>
          <span className="meta">jin on other computers you reach over SSH</span>
        </div>
      </header>
      <div className="machines-body" data-scroll="y">
        <aside className="machines-list">
          <button type="button" className={`machines-item ${pick === "local" ? "is-selected" : ""}`} onClick={() => setPick("local")}>
            <Monitor size={14} />
            <span className="machines-item-name">{localName ?? "This machine"}</span>
            {localName && <span className="meta">this machine</span>}
          </button>
          {machines.map((m) => {
            const s = machineState(m);
            return (
              <button key={m.id} type="button" className={`machines-item ${pick === m.id ? "is-selected" : ""}`} onClick={() => setPick(m.id)}>
                <span className={`machine-dot is-${s.tone}`} />
                <span className="machines-item-name">{m.label}</span>
                {m.home && <span className="machine-pill is-home">home</span>}
                <span className="meta">{s.label}</span>
              </button>
            );
          })}
          <form
            className="machines-add"
            onSubmit={(e) => {
              e.preventDefault();
              setAdding(true);
              void addMachine(host).then((r) => {
                setAdding(false);
                if ("error" in r) return setError(r.error);
                setError(null);
                setHost("");
                setPick(r.id);
                router.refresh();
              });
            }}
          >
            <label className="field">
              Add a machine
              <span className="machine-inline-form">
                <span className="machine-ssh">ssh</span>
                <input className="machine-input" value={host} onChange={(e) => setHost(e.target.value)} placeholder="dev-box.example.com" spellCheck={false} autoCapitalize="off" />
                <button type="submit" className="button small primary" disabled={!host.trim() || adding} aria-label="Add machine">
                  {adding ? <LoaderCircle size={12} className="spin" /> : <Plus size={12} />}
                </button>
              </span>
            </label>
            <p className="meta">Uses your SSH keys and ~/.ssh/config. jin installs Bun, gh and Claude Code there and runs its own daemon.</p>
            {error && <p className="machine-error">{error}</p>}
          </form>
        </aside>
        <main className="machines-main">
          {pick === "local" ? (
            <LocalMachine machines={machines} />
          ) : chosen ? (
            <MachineDetail key={chosen.id} initial={chosen} homeLabel={machines.find((x) => x.home)?.label ?? localName ?? "this machine"} onRemoved={() => (setPick(null), router.refresh())} />
          ) : (
            <Empty place="pane" icon={Server} title="Add a machine you reach with ssh">
              <p>A dev VM, a box under your desk: its tasks, Claude Code sessions and terminals run there, and keep running when this machine sleeps.</p>
            </Empty>
          )}
        </main>
      </div>
    </div>
  );
}
