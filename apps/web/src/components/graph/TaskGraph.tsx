"use client";
import { useCallback, useEffect, useState } from "react";
import { Failed, Loading } from "@/components/States";
import { branchJournal, getJournal } from "@/lib/actions";
import type { JournalView } from "@/lib/daemon";
import { FromEarlier } from "./FromEarlier";
import { GraphInspector } from "./GraphInspector";

/** A task's journal as a graph (its Graph tab), kept fresh while it shows (its agents keep writing). */
export function TaskGraph({ taskId, onOpenFile }: { taskId: string; onOpenFile: (path: string) => void }) {
  const [view, setView] = useState<JournalView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    (live: () => boolean = () => true) =>
      getJournal(taskId).then(
        (v) => {
          if (!live()) return;
          if ("error" in v) setError(v.error);
          else (setView(v), setError(null));
        },
        (e) => live() && setError(String(e)),
      ),
    [taskId],
  );
  useEffect(() => {
    let live = true;
    void load(() => live);
    const t = setInterval(() => document.visibilityState === "visible" && void load(() => live), 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [load]);
  // A new path from an earlier row: the daemon writes the row (and puts the files back, when asked); then the graph shows it.
  const branch = useCallback(
    async (seq: number, why: string, restore: boolean) => {
      const r = await branchJournal(taskId, seq, why, restore);
      if (r) return r.error;
      await load();
      return null;
    },
    [taskId, load],
  );
  if (error && !view) return <Failed message={error} />;
  if (!view) return <Loading />;
  const rows = view.concerns.reduce((n, c) => n + c.entries.filter((e) => e.kind !== "summary").length, 0);
  return (
    <GraphInspector
      view={view}
      title={`${rows} checkpoint${rows === 1 ? "" : "s"}`}
      onBranch={branch}
      onOpenFile={onOpenFile}
      earlier={<FromEarlier taskId={taskId} />}
    />
  );
}
