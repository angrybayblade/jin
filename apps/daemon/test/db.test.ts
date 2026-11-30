import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openDb } from "../src/db";

test("migration 2 keeps existing task sessions and adds chat columns", () => {
  const home = mkdtempSync(join(tmpdir(), "jin-db-"));
  // A v1 database with one task and one session.
  const v1 = new Database(join(home, "jin.db"), { create: true });
  v1.exec(`create table tasks (id text primary key, workspace text not null, type text, slug text not null, repos text not null, dirs text not null, state text not null, source_item text, created_at text not null);
    create table sessions (id text primary key, task_id text not null, harness text not null, harness_session_id text, state text not null, created_at text not null);
    create table feed_items (id text primary key);
    insert into tasks values ('T-1', 'composio', null, 'fix it', '["platform"]', '{"root":"/ws/tasks/T-1","repos":{}}', 'ready', null, 'now');
    insert into sessions values ('s1', 'T-1', 'claude', 'h1', 'idle', 'now');
    pragma user_version = 1;`);
  v1.close();
  const db = openDb(home);
  expect(db.query("select id, kind, task_id, workspace, title, cwd, harness_session_id from sessions").get()).toEqual({
    id: "s1", kind: "task", task_id: "T-1", workspace: "composio", title: "fix it", cwd: "/ws/tasks/T-1", harness_session_id: "h1",
  });
  expect((db.query("pragma user_version").get() as any).user_version).toBeGreaterThanOrEqual(2);
  db.exec("insert into sessions (id, kind, harness, state, created_at) values ('c1', 'slack', 'claude', 'idle', 'now')");
});

test("a room from before threads becomes its General thread: its messages in order, what agents had seen read for them, everything read for you", () => {
  const home = mkdtempSync(join(tmpdir(), "jin-db-rooms-"));
  // The database as it was before threads (migration 27).
  const old = new Database(join(home, "jin.db"), { create: true, strict: true });
  for (const m of MIGRATIONS.slice(0, 26)) old.exec(m);
  old.exec("pragma user_version = 26");
  old.exec("insert into rooms (task_id, created_at) values ('T-1', '2026-11-01T00:00:00Z')");
  old.exec("insert into room_agents (id, task_id, handle, name, brief, access, color, last_seen, created_at) values ('a1', 'T-1', 'reviewer', 'Reviewer', 'b', 'read-only', 'blue', 2, 't')");
  const rows: [string, string, string][] = [["you", "message", "first"], ["a1", "message", "second"], ["room", "note", "a note"], ["you", "message", "third about caching"]];
  for (const [author, kind, text] of rows)
    old.query("insert into room_messages (task_id, author, author_name, kind, text, at) values ('T-1', ?, ?, ?, ?, 't')").run(author, author, kind, text);
  old.close();
  const db = openDb(home);
  expect(db.query("select no, title from room_threads").all()).toEqual([{ no: 1, title: "General" }]);
  expect((db.query("select thread, text from room_messages order by seq").all() as { thread: number; text: string }[]).map((r) => `${r.thread}:${r.text}`)).toEqual(["1:first", "1:second", "1:a note", "1:third about caching"]);
  expect(db.query("select seq from room_reads where reader = 'a1' order by seq").all()).toEqual([{ seq: 1 }, { seq: 2 }]);
  expect((db.query("select count(*) n from room_reads where reader = 'you'").get() as { n: number }).n).toBe(3);
  expect(db.query("select m.text from room_fts join room_messages m on m.seq = room_fts.rowid where room_fts match 'caching'").all()).toEqual([{ text: "third about caching" }]);
});
