"use client";
import { BookMarked, ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { addPreContext, getPreContext, listMemory, refreshPreContext, removePreContext } from "@/lib/actions";
import type { JournalEntry, PreContextPick } from "@/lib/daemon";

/** Find a kept memory and add it to the task's pre-context (yours: a refresh keeps it). */
function AddFromMemory({ taskId, picked, onPicks }: { taskId: string; picked: Set<string>; onPicks: (p: PreContextPick[]) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<JournalEntry[]>([]);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    let live = true;
    const t = setTimeout(() => void listMemory(q.trim()).then((r) => live && setFound(r.slice(0, 6)), () => {}), 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <div className="jr-add">
      <input value={q} placeholder="Add from memory…" onChange={(e) => setQ(e.target.value)} aria-label="Find a kept memory to add to this task" />
      {found.length > 0 && (
        <ul className="jr-add-list">
          {found.map((e) => (
            <li key={e.id}>
              <button type="button" disabled={picked.has(e.id)} onClick={async () => (onPicks((await addPreContext(taskId, e.id)).picks), setQ(""))} title={picked.has(e.id) ? "Already in this task's pre-context" : "Add to this task"}>
                <Plus size={11} />
                <span>{e.text}</span>
                <span className="meta">{e.taskId}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What earlier tasks kept that bears on this one (jin's pick, or yours): every agent in the task starts with it. */
export function FromEarlier({ taskId }: { taskId: string }) {
  const [picks, setPicks] = useState<PreContextPick[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void getPreContext(taskId).then((r) => live && setPicks(r.picks), () => live && setPicks([]));
    return () => {
      live = false;
    };
  }, [taskId]);
  if (picks === null) return null;
  const shown = picks.filter((p) => p.row);
  return (
    <details className="jr-concern jr-earlier" open={shown.length > 0}>
      <summary>
        <ChevronRight size={12} className="jr-chevron" />
        <span className="jr-name">From earlier tasks</span>
        <span className="jr-count">{shown.length}</span>
        <button
          type="button"
          className="button quiet icon-only small jr-earlier-refresh"
          title="Pick again from long-term memory"
          aria-label="Pick again"
          disabled={busy}
          onClick={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              setPicks((await refreshPreContext(taskId)).picks);
            } finally {
              setBusy(false);
            }
          }}
        >
          <RefreshCw size={12} className={busy ? "spin" : undefined} />
        </button>
      </summary>
      {shown.length ? (
        <ul>
          {shown.map((p) => (
            <li key={p.memoryId} className={`jr-entry is-${p.row!.kind}`}>
              <BookMarked size={13} className="jr-kind" aria-label="Kept memory" />
              <div className="jr-body">
                <span className="jr-text">{p.row!.text}</span>
                {p.reason && <div className="jr-why">{p.reason}</div>}
                <span className="jr-meta">
                  from {p.row!.taskId} · {p.by === "you" ? "added by you" : "picked by jin"}
                </span>
              </div>
              <button type="button" className="button quiet icon-only small" title="Leave it out of this task" aria-label="Leave it out" onClick={async () => setPicks((await removePreContext(taskId, p.memoryId)).picks)}>
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta jr-earlier-none">Nothing from earlier tasks bears on this one yet.</p>
      )}
      <AddFromMemory taskId={taskId} picked={new Set(picks.map((p) => p.memoryId))} onPicks={setPicks} />
    </details>
  );
}
