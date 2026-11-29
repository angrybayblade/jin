"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { useState } from "react";
import { chooseNotificationKinds, testNotification } from "@/lib/actions";
import type { NotificationKinds } from "@/lib/daemon";

const summary = (a: NotificationKinds) => {
  const n = a.kinds.filter((k) => k.chosen).length;
  return n ? `${n} of ${a.kinds.length} notify` : "silent";
};

/** Per app, which live events send a desktop notification: a row each, its choices in the side panel. Everything still reaches the feed. */
export function NotificationsPage({ initial }: { initial: NotificationKinds[] }) {
  const [apps, setApps] = useState(initial);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = async (app: NotificationKinds, kind: string) => {
    const chosen = app.kinds.filter((k) => (k.id === kind ? !k.chosen : k.chosen)).map((k) => k.id);
    setBusy(`${app.app}:${kind}`);
    setError(null);
    const r = await chooseNotificationKinds(app.app, chosen);
    setBusy(null);
    if ("error" in r) setError(r.error);
    else setApps(r);
  };
  const app = apps.find((a) => a.app === picked);
  const side = app ? (
    <SidePanel title={app.label} meta={`${summary(app)}; everything from ${app.label} still lands in the feed`}>
      {error && <p className="machine-error">{error}</p>}
      <section className="md-card">
        <ul className="machine-auths">
          {app.kinds.map((k) => (
            <li key={k.id} className="machine-auth">
              <div className="machine-auth-head">
                <label className="live-switch">
                  <input type="checkbox" checked={k.chosen} disabled={busy !== null} onChange={() => void toggle(app, k.id)} />
                  <span className="live-switch-track" />
                </label>
                <div className="machine-auth-name">
                  <span className="machine-auth-tool">{k.label}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </SidePanel>
  ) : (
    <SidePanel
      title="About notifications"
      meta="what notifies you, per app"
      actions={
        <button type="button" className="button small quiet" onClick={() => void testNotification()}>
          Send a test
        </button>
      }
    >
      <div className="side-about">
        <p className="meta">Turns, approvals and finished setups always notify (unless notifications are off). These choices are for live events from Slack, Linear, Notion, Gmail and GitHub; everything still lands in the feed.</p>
        <p className="meta">Pick an app to choose which of its events notify you.</p>
      </div>
    </SidePanel>
  );
  return (
    <SettingsPage title="Notifications" meta={<>what notifies you, per app; everything still lands in the feed</>} side={side}>
      <PickCard title="Apps" meta="live events that notify">
        {apps.map((a) => (
          <PickRow key={a.app} picked={picked === a.app} onPick={() => setPicked(a.app)} lead={<span className={`machine-dot is-${a.kinds.some((k) => k.chosen) ? "ok" : "idle"}`} />} name={a.label} detail={summary(a)} />
        ))}
      </PickCard>
    </SettingsPage>
  );
}
