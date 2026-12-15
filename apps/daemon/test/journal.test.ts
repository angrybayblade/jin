import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { evidenceOf, Journal } from "../src/journal";

const setup = () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "jin-journal-")));
  const terms: Record<string, { taskId: string | null; title: string; root?: string }> = { t1: { taskId: "PLEN-1", title: "Claude 1", root: "/ws/tasks/PLEN-1" }, t2: { taskId: "PLEN-1", title: "Claude 2", root: "/ws/tasks/PLEN-1" }, sh: { taskId: null, title: "Shell" } };
  return new Journal(db, (id) => terms[id] ?? null);
};

test("evidence: changed files (short paths), commits with their message, test runs; nothing for reads", () => {
  expect(evidenceOf("Edit", { file_path: "/ws/tasks/PLEN-1/platform/limiter.py" }, "/ws/tasks/PLEN-1")).toEqual({ type: "file", text: "platform/limiter.py" });
  expect(evidenceOf("Bash", { command: 'git commit -m "fix(apollo): retry on 429"' })).toEqual({ type: "commit", text: "fix(apollo): retry on 429" });
  // A workspace's own check command counts as a test run only where that workspace says so.
  expect(evidenceOf("Bash", { command: "cws check platform" })).toBeNull();
  expect(evidenceOf("Bash", { command: "cws check platform" }, undefined, [/\bcws check\b/])).toEqual({ type: "test", text: "cws check platform" });
  expect(evidenceOf("Bash", { command: "cd platform && pytest tests/limiter" })?.type).toBe("test");
  expect(evidenceOf("Read", { file_path: "/x" })).toBeNull();
  expect(evidenceOf("Bash", { command: "ls" })).toBeNull();
});

test("entries group by concern in the order concerns started; a new label hears the existing ones", () => {
  const j = setup();
  expect(j.add("t1", { concern: "rate limiter", kind: "decision", text: "Retry on 429", why: "Retry-After is unreliable" }).reply).toBe("ok #1");
  expect(j.add("t1", { concern: "tests", kind: "done", text: "Added limiter tests" }).reply).toBe('ok #2; new concern "tests" (existing: rate limiter)');
  // Another case or spacing is the same concern.
  expect(j.add("t2", { concern: "Rate  Limiter", kind: "found", text: "mercury already retries" }).reply).toBe("ok #3");
  const v = j.view("PLEN-1");
  expect(v.concerns.map((c) => [c.name, c.entries.map((e) => `${e.kind}:${e.session}`)])).toEqual([
    ["rate limiter", ["decision:Claude 1", "found:Claude 2"]],
    ["tests", ["done:Claude 1"]],
  ]);
  expect(() => j.add("t1", { concern: "x", kind: "blocked", text: "y" })).toThrow("kind must be one of");
  expect(() => j.add("sh", { concern: "x", kind: "done", text: "y" })).toThrow("Claude Code in a task");
});

test("evidence goes on the latest entry of the same turn; changes with no entry in their turn show as not journaled", () => {
  const j = setup();
  j.turnStarted("t1");
  j.add("t1", { concern: "rate limiter", kind: "decision", text: "Retry on 429" });
  j.evidence("t1", "Edit", { file_path: "/ws/tasks/PLEN-1/platform/limiter.py" });
  j.evidence("t1", "Edit", { file_path: "/ws/tasks/PLEN-1/platform/limiter.py" }); // once per file
  j.evidence("t1", "Bash", { command: "pytest" });
  // Next turn, nothing journaled: the edits are collected apart.
  j.turnStarted("t1");
  j.evidence("t1", "Write", { file_path: "/ws/tasks/PLEN-1/platform/README.md" });
  j.evidence("t1", "Edit", { file_path: "/ws/tasks/PLEN-1/platform/x.py" });
  const v = j.view("PLEN-1");
  expect(v.concerns[0]!.entries[0]!.refs).toEqual([
    { type: "file", text: "platform/limiter.py" },
    { type: "test", text: "pytest" },
  ]);
  expect(v.unjournaled.map((e) => e.refs.map((r) => r.text))).toEqual([["platform/README.md", "platform/x.py"]]);
});

test("recent: journal entries across tasks since a time, newest first, without unjournaled changes", async () => {
  const j = setup();
  j.add("t1", { concern: "rate limiter", kind: "decision", text: "Retry on 429" });
  const mid = new Date().toISOString();
  await Bun.sleep(5);
  j.evidence("sh", "Edit", { file_path: "/x" }); // no task: nothing
  j.turnStarted("t2");
  j.evidence("t2", "Edit", { file_path: "/ws/tasks/PLEN-1/a.ts" }); // unjournaled
  j.add("t2", { concern: "tests", kind: "done", text: "Added limiter tests" });
  expect(j.recent(mid).map((e) => e.text)).toEqual(["Added limiter tests"]);
  expect(j.recent("2000-01-01T00:00:00Z").map((e) => e.text)).toEqual(["Added limiter tests", "Retry on 429"]);
});

test("the journal as a graph: rows numbered in the task, resting on others by #n; replacing one names what rested on it", () => {
  const j = setup();
  j.add("t1", { concern: "rate limiter", kind: "found", text: "Upstream sends Retry-After in ms" });
  j.add("t1", { concern: "rate limiter", kind: "decision", text: "Honour Retry-After", why: "it is reliable", depends_on: [1] });
  j.add("t2", { concern: "tests", kind: "done", text: "Tests for Retry-After", depends_on: ["#2"] });
  j.add("t1", { concern: "rate limiter", kind: "milestone", text: "Limiter works end to end", depends_on: [2, 3] });
  expect(() => j.add("t1", { concern: "x", kind: "done", text: "y", depends_on: [99] })).toThrow("#99 is not in this task's journal".slice(1));
  // A correction: #1 was wrong. What rests on it, directly or through others, is named.
  const r = j.add("t1", { concern: "rate limiter", kind: "found", text: "Retry-After is in seconds, not ms", supersedes: 1 });
  expect(r.reply).toBe("ok #5; #2 rests on #1, which this replaces: revisit it (supersede it, or restate it resting on #5); #3, #4 rest on it in turn");
  const rows = j.view("PLEN-1").concerns.flatMap((c) => c.entries);
  const by = (n: number) => rows.find((e) => e.seq === n)!;
  expect(by(2).dependsOn).toEqual([by(1).id]);
  // Stale: what rests on it directly. Further down waits until that is revisited.
  expect([by(2), by(3), by(4)].map((e) => e.stale)).toEqual([[by(1).id], undefined, undefined]);
  expect(by(5).stale).toBeUndefined();
  // Agents resume from where the work stands: the latest milestone, what came after, what to revisit.
  const text = j.contextText("PLEN-1");
  expect(text).toContain("Latest milestone: #4 Limiter works end to end. Since then: #5.");
  expect(text).toContain("Resting on replaced entries, to revisit: #2 (on #1).");
  expect(text).toContain("- #4 milestone: Limiter works end to end [rests on #2, #3] [Claude 1]");
  // Restating it on the correction clears it.
  j.add("t1", { concern: "rate limiter", kind: "decision", text: "Honour Retry-After, in seconds", depends_on: [5], supersedes: 2 });
  const after = j.view("PLEN-1").concerns.flatMap((c) => c.entries);
  expect(after.find((e) => e.seq === 6)!.stale).toBeUndefined();
  // Replacing #2 makes what rested on it directly stale in turn.
  expect(after.find((e) => e.seq === 3)!.stale).toEqual([by(2).id]);
  expect(after.find((e) => e.seq === 4)!.stale).toEqual([by(2).id]);
});

test("pinned: waits until the code of the rows written so far is pinned; a failed pin does not hold it", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "jin-journal-")));
  let release = () => {};
  const j = new Journal(db, () => null, {
    snapshot: (_t, seq) => (seq === 1 ? new Promise((r) => (release = () => r({ api: "c1" }))) : Promise.reject(new Error("git failed"))),
  });
  const me = { terminalId: null, session: "@engineer" };
  j.write("T", me, { concern: "limits", kind: "decision", text: "Fixed window" });
  j.write("T", me, { concern: "limits", kind: "found", text: "Bursts at the edges" });
  let done = false;
  const waiting = j.pinned("T").then(() => (done = true));
  await Bun.sleep(5);
  expect(done).toBe(false);
  release();
  await waiting;
  expect(j.view("T").concerns.flatMap((c) => c.entries).map((e) => [e.seq, e.code])).toEqual([[1, { api: "c1" }], [2, null]]);
  await j.pinned("T"); // nothing pending: at once
});

test("a new path from an earlier row: files put back or kept, the rows after it left behind, a replaced choice back", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "jin-journal-")));
  let busy: string[] = ["@engineer", "@reviewer"];
  const restored: { seq: number; code: Record<string, string> }[] = [];
  const j = new Journal(db, () => null, {
    snapshot: async (_t, seq) => ({ api: `c${seq}` }),
    restore: async (_t, seq, code) => (restored.push({ seq, code }), { restored: ["api"], skipped: [], before: { api: "f00dfeedcafe0001" } }),
    busy: () => busy,
  });
  const eng = { terminalId: null, session: "@engineer" };
  const w = (kind: string, text: string, more: object = {}) => j.write("T", eng, { concern: "algorithm", kind, text, ...more });
  w("decision", "Fixed window"); // #1
  w("done", "Fixed-window middleware", { depends_on: [1] }); // #2
  w("decision", "Token bucket instead", { supersedes: 1, why: "smoother" }); // #3 replaces #1
  w("found", "Redis has no atomic bucket refill"); // #4

  // Putting the files back waits for the others mid-turn; the one asking is not waited for.
  await expect(j.branch("T", 2, { why: "the bucket was a dead end", restore: true, by: eng })).rejects.toThrow("@reviewer is working in this task");
  busy = ["@engineer"];
  const r = await j.branch("T", "#2", { why: "the bucket was a dead end", restore: true, by: eng });
  expect(restored).toEqual([{ seq: 5, code: { api: "c2" } }]);
  expect(r.entry).toMatchObject({ seq: 5, parent: 2, kind: "pivot", session: "@engineer", text: "Went back to #2: Fixed-window middleware", code: { api: "c2" } });
  expect(r.reply).toBe("ok #5: a new path from #2, the files put back as they were there. Left behind: #3, #4. Read files again before editing.");
  let rows = j.view("T").concerns[0]!.entries;
  expect(rows.filter((e) => e.off).map((e) => e.seq)).toEqual([3, 4]);
  // #1 was replaced only by #3, now left behind: it counts again on the new path.
  expect(rows.find((e) => e.seq === 1)!.status).toBe("active");
  let text = j.contextText("T");
  expect(text).toContain("The task took a new path from #2 at #5 (why: the bucket was a dead end): the files are as they were at #2. Left behind on the old path: #3, #4. Their code changes are gone; what they found may still hold.");
  expect(text).toContain("- #4 found: Redis has no atomic bucket refill [left behind] [@engineer]");
  expect(text).toContain("- #1 decision: Fixed window [@engineer]");

  // Keeping the files: no restore, nothing waited for, the new row pins the files as they are.
  w("done", "Sliding window"); // #6
  const k = await j.branch("T", 4, { why: "the finding still matters", restore: false, by: eng });
  expect(restored.length).toBe(1);
  expect(k.reply).toContain("ok #7: a new path from #4, the files kept as they are. Left behind: #5, #6. What changed since #4: git diff c4 (in api)");
  await Bun.sleep(5);
  rows = j.view("T").concerns[0]!.entries;
  expect(rows.filter((e) => e.off).map((e) => e.seq)).toEqual([5, 6]);
  expect(rows.find((e) => e.seq === 1)!.status).toBe("superseded"); // #3 is on this path again
  text = j.contextText("T");
  expect(text).toContain("the files were kept as they were. Left behind on the old path: #5, #6. Their code changes may still be in the files");
  expect(text).toContain("Replaced: #1 by #3.");

  // One row in full, for an agent walking the graph.
  const one = j.rowText("T", 1);
  expect(one).toContain("#1 decision: Fixed window [replaced] [@engineer]");
  expect(one).toContain("- replaced by #3 decision: Token bucket instead (why: smoother) [@engineer]");
  expect(one).toContain("Rest on it (directly, then through those):\n- #2 done: Fixed-window middleware");
  expect(one).toContain("- api: c1 (compare with now: git diff c1; one file back: git checkout c1 -- <path>)");
  expect(j.rowText("T", 6)).toContain("Left behind: the task went on from #4 at #7");
  // A row with no checkpoint cannot have its files put back; it can still start a path keeping them.
  db.query("update memory set code = null where seq = 3 and task_id = 'T'").run();
  await expect(j.branch("T", 3, { restore: true, by: eng })).rejects.toThrow("#3 has no code checkpoint");
  expect(j.rowText("T", 3)).toContain("No code checkpoint at this row. branch_from {row: 3} starts a new path from it");
});
