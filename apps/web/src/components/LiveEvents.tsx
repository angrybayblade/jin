"use client";
import { Check, ExternalLink, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { getLive, liveConnect, liveInstall, liveCancelLogin, liveLinearTeams, liveListener, liveLogin, liveProjects, liveSetEvent, liveUseProject } from "@/lib/actions";
import type { LiveStatus } from "@/lib/daemon";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";

const NAME: Record<string, string> = { slack: "Slack", linear: "Linear", notion: "Notion", gmail: "Gmail", github: "GitHub" };
const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
const open = (url: string) => void window.open(url, "_blank", "noopener");

type Tone = "ok" | "busy" | "bad" | "idle";
function Dot({ tone }: { tone: Tone }) {
  return <span className={`machine-dot is-${tone}`} />;
}

/** The parts of live events, each a row in the main column and a panel beside it. */
type Part = "composio" | "project" | "accounts" | "events" | "listening";

const signInLine = (s: LiveStatus, installing = false) =>
  s.signedIn
    ? `${s.email ?? "signed in"}${s.org && s.org !== s.email ? ` · ${s.org}` : ""}`
    : s.login.state === "waiting"
      ? s.login.switching
        ? "switching accounts: sign in with the other one in the browser…"
        : "waiting for you in the browser…"
      : s.installed
        ? "not signed in"
        : installing
          ? "installing the composio CLI…"
          : "the composio CLI is not installed on the home";
const listenerTone = (s: LiveStatus): Tone => (s.listener.state === "running" ? "ok" : s.listener.state === "starting" ? "busy" : s.listener.state === "down" ? "bad" : "idle");
const connectedSet = (s: LiveStatus) => new Set(s.accounts.filter((a) => a.status === "ACTIVE").map((a) => a.toolkit));

/** Composio sign-in on the home: installing its CLI, signing in, switching accounts. */
function ComposioPanel({ s, refresh }: { s: LiveStatus; refresh: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const waiting = s.login.state === "waiting";
  const signIn = async (switchAccount = false) => {
    setBusy(true);
    setError(null);
    const r = await liveLogin(switchAccount);
    setBusy(false);
    if ("error" in r) setError(r.error);
    else open(r.url);
    refresh();
  };
  const cancel = async () => {
    setBusy(true);
    const r = await liveCancelLogin();
    setBusy(false);
    if ("error" in r) setError(r.error);
    refresh();
  };
  const install = async () => {
    setInstalling(true);
    setError(null);
    const r = await liveInstall();
    setInstalling(false);
    if ("error" in r) setError(r.error);
    refresh();
  };
  return (
    <SidePanel title="Composio" meta="signed in on the home, once; its connections bring the events">
      <section className="md-card">
        <ul className="machine-auths">
          <li className="machine-auth">
            <div className="machine-auth-head">
              <Dot tone={s.signedIn ? "ok" : waiting ? "busy" : "idle"} />
              <div className="machine-auth-name">
                <span className="meta machine-auth-state">{signInLine(s, installing)}</span>
              </div>
              {!s.installed && (
                <button type="button" className="button small" disabled={installing} onClick={() => void install()} title="Runs Composio's installer on the home (curl -fsSL https://composio.dev/install | bash)">
                  {installing ? <LoaderCircle size={12} className="spin" /> : null} Install
                </button>
              )}
              {s.signedIn && !waiting && (
                <button type="button" className="button small quiet" disabled={busy} onClick={() => void signIn(true)} title="Sign in with another Composio account; the one you have comes back if you cancel">
                  Switch account
                </button>
              )}
              {waiting && (
                <button type="button" className="button small quiet" disabled={busy} onClick={() => void cancel()}>
                  Cancel
                </button>
              )}
              {!s.signedIn && s.installed && (
                <button type="button" className="button small" disabled={busy} onClick={() => void signIn()}>
                  {waiting ? "Open again" : "Sign in"}
                </button>
              )}
            </div>
          </li>
        </ul>
      </section>
      {error && <p className="machine-error">{error}</p>}
    </SidePanel>
  );
}

/** Which org and project jin's triggers live in: the current one, and the others to pick from. */
function ProjectPanel({ s, refresh }: { s: LiveStatus; refresh: () => void }) {
  const [projects, setProjects] = useState<{ orgId: string; org: string; projects: { id: string; name: string }[] }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void liveProjects().then((r) => live && ("error" in r ? setError(r.error) : setProjects(r)));
    return () => {
      live = false;
    };
  }, []);
  return (
    <SidePanel title="Project" meta={s.project ? `${s.project.name} · as user ${s.userId}` : "the Composio project jin's triggers live in"}>
      {error && <p className="machine-error">{error}</p>}
      <section className="md-card">
        <div className="md-card-body">
          {!projects && !error && (
            <p className="meta">
              <LoaderCircle size={12} className="spin" /> Reading your projects…
            </p>
          )}
          {projects?.map((o) => (
            <div key={o.orgId} className="live-projects">
              <span className="meta">{o.org}</span>
              {o.projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`button small ${s.project?.id === p.id ? "primary" : "quiet"}`}
                  onClick={() =>
                    void liveUseProject(o.orgId, p.id, p.name).then((r) => {
                      setError(r?.error ?? null);
                      refresh();
                    })
                  }
                >
                  {p.name}
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
    </SidePanel>
  );
}

/** The apps connected to the project: connecting or reconnecting each. */
function AccountsPanel({ s, refresh }: { s: LiveStatus; refresh: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <SidePanel
      title="Accounts"
      meta={`connected to the ${s.project?.name ?? ""} project as ${s.userId}`}
      actions={
        <button type="button" className="button small quiet icon-only" onClick={refresh} title="Check again" aria-label="Check again">
          <RefreshCw size={12} />
        </button>
      }
    >
      <section className="md-card">
        <ul className="machine-auths">
          {s.accounts.map((a) => {
            const ok = a.status === "ACTIVE";
            return (
              <li key={a.toolkit} className="machine-auth">
                <div className="machine-auth-head">
                  <Dot tone={ok ? "ok" : a.status ? "bad" : "idle"} />
                  <div className="machine-auth-name">
                    <span className="machine-auth-tool">{NAME[a.toolkit] ?? a.toolkit}</span>
                    <span className="meta machine-auth-state">{ok ? "connected" : a.status ? a.status.toLowerCase() : "not connected"}</span>
                  </div>
                  <button
                    type="button"
                    className={`button small ${ok ? "quiet" : ""}`}
                    onClick={() =>
                      void liveConnect(a.toolkit).then((r) => {
                        if ("error" in r) setError(r.error);
                        else open(r.url);
                      })
                    }
                  >
                    {ok ? "Reconnect" : "Connect"} <ExternalLink size={11} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      {error && <p className="machine-error">{error}</p>}
    </SidePanel>
  );
}

function LinearTeams({ chosen, onSave }: { chosen: string[]; onSave: (ids: string[]) => void }) {
  const [teams, setTeams] = useState<{ id: string; name: string; key: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState(new Set(chosen));
  const [q, setQ] = useState("");
  useEffect(() => {
    void liveLinearTeams().then((r) => ("error" in r ? setError(r.error) : setTeams(r)));
  }, []);
  if (error) return <p className="machine-error">{error}</p>;
  if (!teams)
    return (
      <p className="meta setup-done">
        <LoaderCircle size={12} className="spin" /> Loading your Linear teams…
      </p>
    );
  const shown = teams.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="live-teams">
      <input className="machine-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${teams.length} teams`} />
      <div className="live-team-list" data-scroll="y">
        {shown.map((t) => (
          <label key={t.id} className="live-team">
            <input
              type="checkbox"
              checked={pick.has(t.id)}
              onChange={() =>
                setPick((p) => {
                  const n = new Set(p);
                  if (n.has(t.id)) n.delete(t.id);
                  else n.add(t.id);
                  return n;
                })
              }
            />
            <span>{t.name}</span>
          </label>
        ))}
      </div>
      <button type="button" className="button small primary" disabled={!pick.size} onClick={() => onSave([...pick])}>
        Watch {pick.size} team{pick.size === 1 ? "" : "s"}
      </button>
    </div>
  );
}

/** Which events come in: a switch each, and the Linear teams watched. */
function EventsPanel({ s, refresh }: { s: LiveStatus; refresh: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [teams, setTeams] = useState(false);
  const set = async (kind: string, on: boolean, linearTeams?: string[]) => {
    setBusy(kind);
    setError(null);
    const r = await liveSetEvent(kind, on, linearTeams);
    setBusy(null);
    if (r) setError(r.error);
    refresh();
  };
  const connected = connectedSet(s);
  return (
    <SidePanel title="Events" meta="each goes to the feed and its desk; ones for you also notify">
      <section className="md-card">
        <ul className="machine-auths">
          {s.events.map((e) => (
            <li key={e.kind} className="machine-auth">
              <div className="machine-auth-head">
                <label className="live-switch">
                  <input
                    type="checkbox"
                    checked={e.on}
                    disabled={busy !== null || (!e.native && !connected.has(e.toolkit))}
                    onChange={() => (e.kind === "linear" && !e.on ? setTeams(true) : void set(e.kind, !e.on))}
                  />
                  <span className="live-switch-track" />
                </label>
                <div className="machine-auth-name">
                  <span className="machine-auth-tool">{e.label}</span>
                  <span className="meta machine-auth-state">
                    {busy === e.kind
                      ? "updating…"
                      : e.native
                        ? e.on
                          ? s.github?.error
                            ? `gh: ${s.github.error}`
                            : `watching ${e.triggers} PR${e.triggers === 1 ? "" : "s"} with gh${s.github?.lastCheck ? `, checked ${ago(s.github.lastCheck)} ago` : ""}`
                          : "with gh on the home, every 2 minutes"
                        : !connected.has(e.toolkit)
                          ? `connect ${NAME[e.toolkit]} first`
                          : e.on
                            ? `${e.triggers} trigger${e.triggers === 1 ? "" : "s"} on`
                            : ""}
                  </span>
                </div>
                {e.kind === "linear" && e.on && (
                  <button type="button" className="button small quiet" onClick={() => setTeams((v) => !v)}>
                    {s.linearTeams.length} team{s.linearTeams.length === 1 ? "" : "s"}
                  </button>
                )}
              </div>
              {e.kind === "linear" && teams && (
                <div className="machine-auth-body">
                  <LinearTeams
                    chosen={s.linearTeams}
                    onSave={(ids) => {
                      setTeams(false);
                      void set("linear", true, ids);
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      {error && <p className="machine-error">{error}</p>}
    </SidePanel>
  );
}

/** The listener: its state, restarting it, and the events as they arrive. */
function ListeningPanel({ s, refresh }: { s: LiveStatus; refresh: () => void }) {
  return (
    <SidePanel
      title="Listening"
      badge={<Dot tone={listenerTone(s)} />}
      meta={`${s.listener.state}${s.listener.since && s.listener.state === "running" ? ` since ${ago(s.listener.since)} ago` : ""}`}
      actions={
        <button type="button" className="button small quiet icon-only" onClick={() => void liveListener(true).then(refresh)} title="Restart the listener" aria-label="Restart the listener">
          <RefreshCw size={12} />
        </button>
      }
    >
      {s.listener.error && <p className="machine-error">{s.listener.error}</p>}
      <section className="md-card">
        <div className="md-card-head is-static">
          <h3>Recent</h3>
          <span className="meta">{s.recent.length ? `${s.recent.length}` : "none yet"}</span>
        </div>
        {s.recent.length === 0 ? (
          <p className="meta live-empty">No events yet. They show here as they arrive.</p>
        ) : (
          <ul className="live-events">
            {s.recent.map((e) => (
              <li key={e.id} className={`live-event ${e.forYou ? "is-for-you" : ""}`}>
                <span className="live-event-when">{ago(e.at)}</span>
                <span className="live-event-tool">{NAME[e.toolkit] ?? e.toolkit}</span>
                <span className="live-event-title" title={e.summary}>
                  {e.title}
                </span>
                {e.url && (
                  <button type="button" className="button small quiet icon-only" onClick={() => open(e.url!)} aria-label="Open">
                    <ExternalLink size={12} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </SidePanel>
  );
}

/**
 * Live events from Slack, Linear, Notion, Gmail and GitHub through Composio, running on the home:
 * each part a row in the main column, its detail beside it. Until it is set up, the side panel
 * holds the next step; after, what is coming in.
 */
export function LiveEvents({ initial, home }: { initial: LiveStatus; home: string }) {
  const [s, setS] = useState(initial);
  const [picked, setPicked] = useState<Part | null>(null);
  const refresh = () => void getLive().then(setS, () => {});
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 4000);
    return () => clearInterval(t);
  }, []);
  const ready = Boolean(s.signedIn && s.project);
  const shown: Part = picked && (ready || picked === "composio" || (picked === "project" && s.signedIn)) ? picked : !s.signedIn ? "composio" : !s.project ? "project" : "listening";
  const connected = connectedSet(s);
  const on = s.events.filter((e) => e.on).length;
  const Panel = { composio: ComposioPanel, project: ProjectPanel, accounts: AccountsPanel, events: EventsPanel, listening: ListeningPanel }[shown];
  return (
    <SettingsPage
      title="Live events"
      meta={<>Slack, Linear, Notion, Gmail and GitHub through Composio, on {home}</>}
      side={<Panel s={s} refresh={refresh} />}
      actions={
        ready && s.listener.state === "running" ? (
          <span className="meta setup-done">
            <Check size={12} className="step-done" /> listening
          </span>
        ) : undefined
      }
    >
      <PickCard title="Live events" meta={ready ? "pick one to see and change it" : "sign in and pick a project to start"}>
        <PickRow picked={shown === "composio"} onPick={() => setPicked("composio")} lead={<Dot tone={s.signedIn ? "ok" : s.login.state === "waiting" ? "busy" : "idle"} />} name="Composio" detail={signInLine(s)} />
        {s.signedIn && <PickRow picked={shown === "project"} onPick={() => setPicked("project")} lead={<Dot tone={s.project ? "ok" : "idle"} />} name="Project" detail={s.project ? `${s.project.name} · as user ${s.userId}` : "none yet"} />}
        {ready && <PickRow picked={shown === "accounts"} onPick={() => setPicked("accounts")} lead={<Dot tone={connected.size ? "ok" : "idle"} />} name="Accounts" detail={`${connected.size} of ${s.accounts.length} connected`} />}
        {ready && <PickRow picked={shown === "events"} onPick={() => setPicked("events")} lead={<Dot tone={on ? "ok" : "idle"} />} name="Events" detail={on ? `${on} of ${s.events.length} on` : "none on"} />}
        {ready && (
          <PickRow
            picked={shown === "listening"}
            onPick={() => setPicked("listening")}
            lead={<Dot tone={listenerTone(s)} />}
            name="Listening"
            detail={`${s.listener.state}${s.listener.since && s.listener.state === "running" ? ` since ${ago(s.listener.since)} ago` : ""}${s.recent[0] ? ` · last event ${ago(s.recent[0].at)} ago` : ""}`}
          />
        )}
      </PickCard>
    </SettingsPage>
  );
}
