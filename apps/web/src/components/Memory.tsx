"use client";
import { BookMarked, CheckCircle2, Flag, Hash, Lightbulb, Pencil, Search, Shuffle, Split, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Empty } from "@/components/States";
import { PickCard, PickRow, SettingsPage, SidePanel } from "@/components/SettingsPage";
import { editMemory, listMemory } from "@/lib/actions";
import type { JournalEntry } from "@/lib/daemon";

/**
 * jin's long-term memory: what finished tasks kept (jin decides when a task is merged or wrapped
 * up; agents never do). Agents search it, and each task starts with what bears on it. Here you
 * read it, reword a row, or forget one.
 */

const KIND = { decision: { Icon: Split, label: "Decision" }, found: { Icon: Lightbulb, label: "Learned" }, done: { Icon: CheckCircle2, label: "Done" }, summary: { Icon: BookMarked, label: "Task summary" }, change: { Icon: Pencil, label: "Change" }, milestone: { Icon: Flag, label: "Milestone" }, pivot: { Icon: Shuffle, label: "Pivot" } } as const;

/** One memory in the side panel: all of it, why, what it points to, where it came from; reword or forget it. */
function MemoryPanel({ e, onChange }: { e: JournalEntry; onChange: (next: JournalEntry | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(e.text);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { label } = KIND[e.kind] ?? KIND.found;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onChange(await editMemory(e.id, { text }));
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const forget = async () => {
    if (!armed) return setArmed(true);
    setBusy(true);
    try {
      await editMemory(e.id, { forget: true });
      onChange(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const ids = e.refs.filter((r) => r.type === "id");
  return (
    <SidePanel
      title={label}
      meta={`from ${e.taskId}${e.machine ? ` on ${e.machine}` : ""} · ${new Date(e.at).toLocaleDateString()}`}
      actions={
        <>
          {!editing && (
            <button type="button" className="button quiet icon-only small" onClick={() => setEditing(true)} title="Reword" aria-label="Reword">
              <Pencil size={13} />
            </button>
          )}
          <button type="button" className={`button quiet icon-only small ${armed ? "is-armed" : ""}`} disabled={busy} onClick={() => void forget()} title={armed ? "Click again: agents no longer find it" : "Forget: agents no longer find it"} aria-label="Forget">
            <X size={13} />
          </button>
        </>
      }
    >
      {armed && <p className="machine-notice is-danger">Click again to forget it: agents will no longer find it.</p>}
      {error && <p className="machine-error">{error}</p>}
      <section className="md-card">
        <div className="md-card-body mem-detail">
          {editing ? (
            <div className="mem-edit">
              <textarea value={text} rows={4} onChange={(ev) => setText(ev.target.value)} aria-label="Reword this memory" />
              <div className="mem-actions">
                <button type="button" className="button quiet small" onClick={() => (setEditing(false), setText(e.text))} disabled={busy}>
                  Cancel
                </button>
                <button type="button" className="button small primary" onClick={() => void save()} disabled={busy || !text.trim() || text.trim() === e.text}>
                  Save
                </button>
              </div>
            </div>
          ) : (
            <p className="mem-text">{e.text}</p>
          )}
          {e.why && <p className="mem-why">{e.why}</p>}
          {ids.length > 0 && (
            <span className="jr-refs">
              {ids.map((r) => (
                <span key={r.text} className="jr-ref" title={r.text}>
                  <Hash size={11} /> <span>{r.text}</span>
                </span>
              ))}
            </span>
          )}
        </div>
      </section>
      <section className="md-card">
        <div className="md-card-head is-static">
          <h3>Where it came from</h3>
        </div>
        <div className="md-card-body">
          <dl className="ws-facts">
            <div>
              <dt>Kind</dt>
              <dd>{label}</dd>
            </div>
            {e.concern && e.kind !== "summary" && (
              <div>
                <dt>About</dt>
                <dd>{e.concern}</dd>
              </div>
            )}
            <div>
              <dt>Task</dt>
              <dd className="mono">{e.taskId}</dd>
            </div>
            {e.machine && (
              <div>
                <dt>Machine</dt>
                <dd>{e.machine}</dd>
              </div>
            )}
            {e.workspace && (
              <div>
                <dt>Workspace</dt>
                <dd>{e.workspace}</dd>
              </div>
            )}
            <div>
              <dt>Kept</dt>
              <dd>{new Date(e.at).toLocaleString()}</dd>
            </div>
          </dl>
        </div>
      </section>
    </SidePanel>
  );
}

export function MemoryPage({ initial, home }: { initial: JournalEntry[]; home: string }) {
  const [rows, setRows] = useState(initial);
  const [q, setQ] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const workspaces = useMemo(() => [...new Set(initial.map((r) => r.workspace).filter((w): w is string => Boolean(w)))].sort(), [initial]);
  useEffect(() => {
    const t = setTimeout(() => void listMemory(q.trim() || undefined, workspace || undefined).then(setRows, () => {}), q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, workspace]);
  const e = rows.find((r) => r.id === picked);
  const side = e ? (
    <MemoryPanel key={e.id} e={e} onChange={(next) => (setRows((list) => (next ? list.map((x) => (x.id === next.id ? next : x)) : list.filter((x) => x.id !== e.id))), next ? null : setPicked(null))} />
  ) : (
    <SidePanel title="About memory" meta="what finished tasks kept">
      <div className="side-about">
        <p className="meta">Only what no record holds: decisions with the reason behind them, and facts nobody wrote down. What commits, PRs, issues and threads already say stays there; each task&apos;s summary points to them.</p>
        <p className="meta">jin keeps these when a task is merged or wrapped up; agents never add here themselves. Agents search this memory, and each task starts with what bears on it.</p>
        <p className="meta">Pick one to read all of it, reword it or forget it.</p>
      </div>
    </SidePanel>
  );
  return (
    <SettingsPage title="Memory" meta={<>what finished tasks kept · on {home}</>} side={side}>
      <div className="mem-tools">
        <label className="docs-search">
          <Search size={13} />
          <input value={q} placeholder="Find in memory…" onChange={(ev) => setQ(ev.target.value)} aria-label="Find in memory" />
        </label>
        {workspaces.length > 1 && (
          <select value={workspace} onChange={(ev) => setWorkspace(ev.target.value)} aria-label="Workspace">
            <option value="">Every workspace</option>
            {workspaces.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        )}
      </div>
      <PickCard
        title="Kept"
        meta={rows.length ? `${rows.length}${q ? " matching" : ""}` : undefined}
        empty={<Empty title={q ? "Nothing matches" : "Nothing kept yet"}>{q ? "Try other words." : "When a task is merged, or you wrap one up, jin keeps here what no record holds: its decisions and their reasons, and facts nobody wrote down."}</Empty>}
      >
        {rows.map((r) => {
          const { Icon, label } = KIND[r.kind] ?? KIND.found;
          return <PickRow key={r.id} text picked={picked === r.id} onPick={() => setPicked(r.id)} lead={<Icon size={14} aria-label={label} />} name={r.text} detail={`${r.taskId} · ${new Date(r.at).toLocaleDateString()}`} />;
        })}
      </PickCard>
    </SettingsPage>
  );
}
