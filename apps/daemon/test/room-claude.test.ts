import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportHistory } from "../src/history";
import { RoomClaude } from "../src/room-claude";
import { Database } from "bun:sqlite";

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "jin-room-claude-"));
  const home = join(root, "jin");
  const user = join(root, "dot-claude");
  mkdirSync(join(user, "skills"), { recursive: true });
  writeFileSync(join(user, "settings.json"), "{}");
  const userJson = join(root, "dot-claude.json");
  writeFileSync(userJson, JSON.stringify({ mcpServers: { lemma: { command: "lemma" } }, projects: { "/x": {} } }));
  return { home, user, userJson };
}

const transcript = (claudeDir: string, id: string) => {
  const folder = join(claudeDir, "projects", "-work-task");
  mkdirSync(join(folder, id), { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), '{"type":"user"}\n');
  writeFileSync(join(folder, id, "tool.txt"), "x");
};

test("a room agent's Claude folder: unused until it is signed in; then your settings linked, your MCP servers copied, its sessions moved in", async () => {
  const { home, user, userJson } = dirs();
  let signedIn = false;
  let asked = 0;
  const rc = new RoomClaude(home, { userDir: user, userJson, signedIn: async () => (asked++, signedIn) });
  transcript(user, "s-1");

  // Not signed in: your own folder, as before; nothing moves.
  expect(await rc.env("s-1")).toEqual({});
  expect(existsSync(join(user, "projects", "-work-task", "s-1.jsonl"))).toBe(true);
  // Asked again only after a minute.
  signedIn = true;
  expect(await rc.env("s-1")).toEqual({});
  expect(asked).toBe(1);

  const fresh = new RoomClaude(home, { userDir: user, userJson, signedIn: async () => true });
  expect(await fresh.env("s-1")).toEqual({ CLAUDE_CONFIG_DIR: join(home, "claude") });
  const dir = join(home, "claude");
  expect(readlinkSync(join(dir, "settings.json"))).toBe(join(user, "settings.json"));
  expect(readlinkSync(join(dir, "skills"))).toBe(join(user, "skills"));
  expect(existsSync(join(dir, "CLAUDE.md"))).toBe(false); // you have none: nothing to link
  const json = join(dir, ".claude.json");
  expect(JSON.parse(readFileSync(json, "utf8"))).toEqual({ mcpServers: { lemma: { command: "lemma" } } });
  expect(statSync(json).mode & 0o777).toBe(0o600);
  // The session from before moved in, with its folder, so it resumes there.
  expect(existsSync(join(user, "projects", "-work-task", "s-1.jsonl"))).toBe(false);
  expect(readFileSync(join(dir, "projects", "-work-task", "s-1.jsonl"), "utf8")).toContain("user");
  expect(existsSync(join(dir, "projects", "-work-task", "s-1", "tool.txt"))).toBe(true);

  // A server you add reaches room agents on their next turn; what Claude Code keeps there stays.
  writeFileSync(json, JSON.stringify({ mcpServers: { lemma: { command: "lemma" } }, numStartups: 3 }));
  writeFileSync(userJson, JSON.stringify({ mcpServers: { lemma: { command: "lemma" }, gh: { command: "gh-mcp" } } }));
  await fresh.env();
  expect(JSON.parse(readFileSync(json, "utf8"))).toEqual({ mcpServers: { lemma: { command: "lemma" }, gh: { command: "gh-mcp" } }, numStartups: 3 });
  expect(lstatSync(join(dir, "settings.json")).isSymbolicLink()).toBe(true);

  // Signed out again: its sessions go back to your folder, so they still resume.
  const out = new RoomClaude(home, { userDir: user, userJson, signedIn: async () => false });
  expect(await out.env("s-1")).toEqual({});
  expect(existsSync(join(user, "projects", "-work-task", "s-1.jsonl"))).toBe(true);
  expect(existsSync(join(dir, "projects", "-work-task", "s-1.jsonl"))).toBe(false);
});

test("moving jin's history takes a room agent's transcript from jin's own Claude folder too", () => {
  const { home, user } = dirs();
  transcript(join(home, "claude"), "s-2");
  const db = new Database(":memory:");
  db.run("create table sessions (id text, kind text, harness_session_id text, created_at text)");
  db.run("create table events (session_id text, seq integer, created_at text)");
  db.run("create table approvals (session_id text, created_at text)");
  db.run("create table feed_items (received_at text)");
  db.run("insert into sessions values ('room-1', 'room', 's-2', '2026-12-23')");
  expect(exportHistory(db, { claudeDir: user }).transcripts).toEqual([]);
  expect(exportHistory(db, { claudeDir: user, home }).transcripts?.map((t) => Object.keys(t.files).sort())).toEqual([["s-2.jsonl", "s-2/tool.txt"]]);
});
