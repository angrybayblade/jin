"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearProblems } from "@/lib/actions";
import type { Problem } from "@/lib/daemon";
import { act } from "@/lib/notices";

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};

type Group = { id: string; label: string; problems: Problem[]; error: string | null };

/** A machine's state in a few words: not answering, how many problems and when the last was, or none. */
const line = (g: Group) => (g.error ? "not answering" : g.problems.length ? `${g.problems.length} problem${g.problems.length === 1 ? "" : "s"} · last ${ago(g.problems.reduce((a, p) => (p.lastAt > a ? p.lastAt : a), g.problems[0]!.lastAt))}` : "no problems");

/** Background failures per machine: a row each; the picked one's failures (what jin was doing, what it said, how often, when last) in the side panel. */
export function ProblemsPage({ groups }: { groups: Group[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const total = groups.reduce((n, g) => n + g.problems.length, 0);
  const g = groups.find((x) => x.id === picked);
  const clear = async (x: Group) => {
    setBusy(x.id);
    await act(`Couldn't clear ${x.label}'s problems`, () => clearProblems(x.id));
    setBusy(null);
    router.refresh();
  };
  const side = g ? (
    <SidePanel
      title={g.label}
      meta={line(g)}
      actions={
        g.problems.length > 0 && (
          <button type="button" className="button small quiet" disabled={busy === g.id} onClick={() => void clear(g)}>
            Clear
          </button>
        )
      }
    >
      {g.error && <p className="machine-error">Not answering: {g.error}</p>}
      {g.problems.length > 0 ? (
        <section className="md-card">
          <ul className="problems-list">
            {g.problems.map((p) => (
              <li key={`${p.scope}:${p.message}`}>
                <span className="problems-scope">{p.scope}</span>
                <span className="problems-message">{p.message}</span>
                <span className="meta">
                  {p.count > 1 ? `${p.count} times, since ${ago(p.firstAt)} · ` : ""}
                  {ago(p.lastAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        !g.error && <p className="meta">Nothing has failed in the background on {g.label} since jin last started there.</p>
      )}
    </SidePanel>
  ) : (
    <SidePanel title="About problems" meta={total ? `${total} across ${groups.filter((x) => x.problems.length).length} machine${groups.filter((x) => x.problems.length).length === 1 ? "" : "s"}` : "nothing failed"}>
      <div className="side-about">
        <p className="meta">What jin did in the background that failed: syncing PRs, tunnels, lookups. Each machine keeps its own since jin last started there.</p>
        <p className="meta">{total ? "Pick a machine to see what failed and clear it." : "Nothing has failed in the background since jin last started."}</p>
      </div>
    </SidePanel>
  );
  return (
    <SettingsPage
      title="Problems"
      meta={<>what jin did in the background that failed: syncing PRs, tunnels, lookups</>}
      side={side}
      actions={
        <button type="button" className="button small quiet" onClick={() => router.refresh()}>
          Refresh
        </button>
      }
    >
      <PickCard title="Machines" meta={total ? `${total} problem${total === 1 ? "" : "s"}` : "no problems"}>
        {groups.map((x) => (
          <PickRow key={x.id} picked={picked === x.id} onPick={() => setPicked(x.id)} lead={<span className={`machine-dot is-${x.error || x.problems.length ? "bad" : "ok"}`} />} name={x.label} detail={line(x)} />
        ))}
      </PickCard>
    </SettingsPage>
  );
}
