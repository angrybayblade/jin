"use client";
import { useMemo, useState } from "react";
import { type DemoBack, demoJournal } from "./demo";
import { GraphInspector } from "./GraphInspector";

/** The inspector on a made-up task (dev only): see components/graph/demo.ts for the story. Going back works here, in the page only. */
export function DemoGraph() {
  const [backs, setBacks] = useState<DemoBack[]>([]);
  const view = useMemo(() => demoJournal(backs), [backs]);
  const rows = view.concerns.reduce((n, c) => n + c.entries.length, 0) + view.unjournaled.length;
  return (
    <GraphInspector
      view={view}
      title="Graph · PLEN-142 (demo)"
      meta={`rate limiting for the public API · ${rows} checkpoints, demo data`}
      onBranch={async (to, why, restore) => (setBacks((b) => [...b, { to, why, restore }]), null)}
    />
  );
}
