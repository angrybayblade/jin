"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { useEffect, useState } from "react";
import { chooseNotificationKinds, getPushDevices, removePushDevice, testNotification } from "@/lib/actions";
import type { NotificationKinds, PushDevices } from "@/lib/daemon";
import { disablePush, enablePush, pushState, type PushState } from "@/lib/push-client";

/** What this device can do about notifications, in a line. */
const STATE: Record<PushState, string> = {
  on: "on for this device",
  off: "not on for this device",
  "home-screen": "on iPhone and iPad: add jin to the Home Screen (Share, then Add to Home Screen), open it from there, and allow them here",
  insecure: "only at jin's https address",
  blocked: "blocked for jin in this browser's settings",
  unsupported: "this browser cannot get them",
};
const since = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });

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
  // Your phones: the devices the daemon sends to, and this one's state.
  const [push, setPush] = useState<PushDevices | null>(null);
  const [here, setHere] = useState<{ state: PushState; id: string | null } | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  useEffect(() => {
    // An older jin (on the home) has no phones yet: say what to do.
    void getPushDevices().then((r) => ("error" in r ? setPushError(/not found/i.test(r.error) ? "The jin this talks to is older: update it (Machines, the home, Update jin) to send notifications to phones." : r.error) : setPush(r)));
  }, []);
  useEffect(() => {
    if (push) void pushState(push.devices).then(setHere);
  }, [push]);
  const changed = (r: PushDevices | { error: string }) => {
    setBusy(null);
    if ("error" in r) setPushError(r.error);
    else (setPushError(null), setPush(r));
  };
  const allow = () => {
    if (!push) return;
    setBusy("push");
    enablePush(push.key).then(changed, (e: unknown) => changed({ error: e instanceof Error ? e.message : String(e) }));
  };
  const forget = (id: string) => {
    setBusy("push");
    setPicked(null);
    (id === here?.id ? disablePush(id) : removePushDevice(id)).then(changed, (e: unknown) => changed({ error: e instanceof Error ? e.message : String(e) }));
  };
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
  const device = push?.devices.find((d) => `device:${d.id}` === picked);
  const side = device ? (
    <SidePanel
      title={device.label}
      meta={`${device.id === here?.id ? "this device; " : ""}since ${since(device.since)}`}
      actions={
        <button type="button" className="button small quiet" disabled={busy !== null} onClick={() => forget(device.id)}>
          Remove
        </button>
      }
    >
      <div className="side-about">
        <p className="meta">It gets what your Mac shows, unless you used jin on any device in the last two minutes. A tap opens the place in jin.</p>
        <p className="meta">Each notification is encrypted to the device: the push service that carries it (Apple's, on an iPhone) cannot read it.</p>
      </div>
    </SidePanel>
  ) : app ? (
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
        <p className="meta">Phones: open jin on the phone (on iPhone, from the Home Screen), come here and tap Allow on this device. It gets the same notifications, except while you are using jin.</p>
      </div>
    </SidePanel>
  );
  return (
    <SettingsPage title="Notifications" meta={<>what notifies you, per app; everything still lands in the feed</>} side={side}>
      <PickCard
        title="Phones"
        meta={here ? STATE[here.state] : pushError ? undefined : "…"}
        action={
          here?.state === "off" && push ? (
            <button type="button" className="button small" disabled={busy !== null} onClick={allow}>
              Allow on this device
            </button>
          ) : undefined
        }
        empty={<p className="meta">{pushError ?? "No phone gets notifications yet."}</p>}
      >
        {push?.devices.map((d) => (
          <PickRow key={d.id} picked={picked === `device:${d.id}`} onPick={() => setPicked(`device:${d.id}`)} lead={<span className="machine-dot is-ok" />} name={d.label} detail={`${d.id === here?.id ? "this device · " : ""}since ${since(d.since)}`} />
        ))}
      </PickCard>
      <PickCard title="Apps" meta="live events that notify">
        {apps.map((a) => (
          <PickRow key={a.app} picked={picked === a.app} onPick={() => setPicked(a.app)} lead={<span className={`machine-dot is-${a.kinds.some((k) => k.chosen) ? "ok" : "idle"}`} />} name={a.label} detail={summary(a)} />
        ))}
      </PickCard>
    </SettingsPage>
  );
}
