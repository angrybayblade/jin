"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { deleteHook, getHooks, saveHook } from "@/lib/actions";
import type { Hook, HooksStatus } from "@/lib/daemon";

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

type Draft = Partial<Hook> & { filterText: string };
const toDraft = (h?: Hook): Draft => ({ ...(h ?? { event: "task.merged", enabled: true, name: "", instructions: "" }), filterText: h ? Object.entries(h.filter).map(([k, v]) => `${k}=${v}`).join("\n") : "" });
/** "toolkit=slack" lines, one per field. */
const parseFilter = (t: string): Record<string, string> =>
  Object.fromEntries(
    t
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf("=");
        return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : [l, ""];
      }),
  );

/** One hook in the side panel: its event, filter and instructions to edit, and its recent runs. A new one when `hook` is absent. */
function HookPanel({ hook, s, onSaved, onGone }: { hook?: Hook; s: HooksStatus; onSaved: (h: Hook) => void; onGone: () => void }) {
  const [d, setD] = useState<Draft>(toDraft(hook));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const event = s.events.find((e) => e.id === d.event);
  const runs = hook ? s.runs.filter((r) => r.hookId === hook.id) : [];
  const changed = JSON.stringify(d) !== JSON.stringify(toDraft(hook));
  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await saveHook({ id: hook?.id, name: d.name, event: d.event, instructions: d.instructions, enabled: d.enabled, filter: parseFilter(d.filterText) });
    setBusy(false);
    if ("error" in r) return setError(r.error);
    onSaved(r);
  };
  const remove = async () => {
    if (!hook) return;
    if (!armed) return setArmed(true);
    const r = await deleteHook(hook.id);
    if ("error" in r) setError(r.error);
    else onGone();
  };
  return (
    <SidePanel
      title={hook?.name || "New hook"}
      meta={hook ? `${hook.enabled ? "on" : "off"} · ${s.events.find((e) => e.id === hook.event)?.label ?? hook.event}` : "an agent follows your instructions when the event happens"}
      actions={
        hook && (
          <button type="button" className={`button small quiet icon-only ${armed ? "is-armed" : ""}`} onClick={() => void remove()} title={armed ? "Click again to delete this hook" : "Delete this hook"} aria-label="Delete this hook">
            <Trash2 size={13} />
          </button>
        )
      }
    >
      {armed && <p className="machine-notice is-danger">Click the bin again to delete {hook?.name}. Chats it started stay.</p>}
      <section className="md-card hook-card">
        <div className="md-card-body hook-form">
          <div className="field-row">
            <label className="field">
              <span>Name</span>
              <input value={d.name ?? ""} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Clean up after a merge" />
            </label>
            <label className="field">
              <span>When</span>
              <select value={d.event} onChange={(e) => setD({ ...d, event: e.target.value as Hook["event"] })}>
                {s.events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {event && <p className="meta">{event.description}</p>}
          <label className="field">
            <span>Only when (optional, one field=value per line; /pattern/ to match)</span>
            <textarea rows={2} value={d.filterText} onChange={(e) => setD({ ...d, filterText: e.target.value })} placeholder={event?.id === "live.event" ? "toolkit=slack\nforYou=true" : "pr.repo=acme/api"} />
            {event && <span className="meta">fields: {event.fields.join(", ")}</span>}
          </label>
          <label className="field">
            <span>Instructions for the agent</span>
            <textarea rows={12} value={d.instructions ?? ""} onChange={(e) => setD({ ...d, instructions: e.target.value })} placeholder="Steps the agent follows. It gets the event's details, jin's tools and your connectors; anything outward waits for your approval." />
          </label>
          {error && <p className="machine-error">{error}</p>}
          <div className="hook-actions">
            <span className="hook-spacer" />
            {(changed || !hook) && (
              <button type="button" className="button quiet small" onClick={() => (hook ? setD(toDraft(hook)) : onGone())}>
                {hook ? "Undo changes" : "Cancel"}
              </button>
            )}
            <button type="button" className="button small primary" disabled={busy || (hook ? !changed : !d.name?.trim())} onClick={() => void save()}>
              {busy ? "Saving…" : hook ? "Save" : "Add hook"}
            </button>
          </div>
        </div>
      </section>
      {hook && (
        <section className="md-card">
          <div className="md-card-head is-static">
            <h3>Recent runs</h3>
            <span className="meta">{runs.length ? `${runs.length}` : "none yet"}</span>
          </div>
          {runs.length > 0 && (
            <div className="md-card-body">
              <ul className="hook-runs">
                {runs.slice(0, 10).map((r) => (
                  <li key={r.id}>
                    <span className="meta">{ago(r.at)} ago</span> <span className="mono">{r.key}</span>{" "}
                    {r.chatId ? <Link href={`/?chat=${r.chatId}`}>open chat</Link> : <span className="machine-error">{r.error}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </SidePanel>
  );
}

type Picked = { kind: "hook"; id: string } | { kind: "new" } | null;

export function HooksPage({ initial, home }: { initial: HooksStatus; home: string }) {
  const [s, setS] = useState(initial);
  const [picked, setPicked] = useState<Picked>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void getHooks().then(setS, () => {});
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 10_000);
    return () => clearInterval(t);
  }, []);
  const hook = picked?.kind === "hook" ? s.hooks.find((h) => h.id === picked.id) : undefined;
  const label = (h: Hook) => s.events.find((e) => e.id === h.event)?.label ?? h.event;
  const toggle = async (h: Hook) => {
    setError(null);
    const r = await saveHook({ id: h.id, enabled: !h.enabled });
    if ("error" in r) setError(r.error);
    refresh();
  };
  const side =
    picked?.kind === "new" ? (
      <HookPanel key="new" s={s} onSaved={(h) => (refresh(), setPicked({ kind: "hook", id: h.id }))} onGone={() => setPicked(null)} />
    ) : hook ? (
      <HookPanel key={hook.id} hook={hook} s={s} onSaved={() => refresh()} onGone={() => (setPicked(null), refresh())} />
    ) : (
      <SidePanel title="About hooks" meta="when something happens, an agent follows your instructions">
        <div className="side-about">
          <p className="meta">
            A hook starts a jin chat with its instructions and the event&apos;s details, once per event. The agent has jin&apos;s tools and your connectors; Linear and Slack changes, and removing worktrees, wait for your approval.
          </p>
          <p className="meta">Pick a hook to edit it, or add one. You can also ask jin in the chat to set one up.</p>
        </div>
      </SidePanel>
    );
  return (
    <SettingsPage
      title="Hooks"
      meta={<>when something happens, an agent follows your instructions · on {home}</>}
      side={side}
      actions={
        <button type="button" className={`button small ${picked?.kind === "new" ? "is-picked" : ""}`} onClick={() => setPicked({ kind: "new" })}>
          <Plus size={13} /> New hook
        </button>
      }
    >
      {error && <p className="machine-error">{error}</p>}
      <PickCard
        title="Hooks"
        meta={s.hooks.length ? `${s.hooks.filter((h) => h.enabled).length} of ${s.hooks.length} on` : undefined}
        empty={
          <button type="button" className="ws-empty" onClick={() => setPicked({ kind: "new" })}>
            No hooks yet. Add one, or ask jin in the chat to set one up.
          </button>
        }
      >
        {s.hooks.map((h) => {
          const last = s.runs.find((r) => r.hookId === h.id);
          return (
            <PickRow
              key={h.id}
              picked={hook?.id === h.id}
              onPick={() => setPicked({ kind: "hook", id: h.id })}
              before={
                <label className="live-switch" title={h.enabled ? "On" : "Off"}>
                  <input type="checkbox" checked={h.enabled} onChange={() => void toggle(h)} aria-label={`${h.name}: ${h.enabled ? "on" : "off"}`} />
                  <span className="live-switch-track" />
                </label>
              }
              name={h.name}
              detail={`${label(h)}${Object.keys(h.filter).length ? ` · ${Object.entries(h.filter).map(([k, v]) => `${k}=${v}`).join(", ")}` : ""}`}
              trail={last && <span className="meta pick-trail">ran {ago(last.at)} ago</span>}
            />
          );
        })}
      </PickCard>
    </SettingsPage>
  );
}
