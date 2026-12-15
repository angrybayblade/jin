"use client";
import { ActivityPanel } from "./ActivityPanel";
import { FilesPanel } from "./FilesPanel";

export type SideTab = "files" | "activity";

/** The task's right panel: its files, or its Activity (what it follows). The top bar switches it. */
export function TaskSidePanel({ tab, taskId, openPath, onOpen }: { tab: SideTab; taskId: string; openPath: string | null; onOpen: (path: string) => void }) {
  return (
    <div className="task-side">
      {tab === "files" ? <FilesPanel taskId={taskId} openPath={openPath} onOpen={onOpen} /> : <ActivityPanel taskId={taskId} />}
    </div>
  );
}
