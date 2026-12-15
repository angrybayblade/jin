// A32: every row of a task's journal is a checkpoint of its code: the files as they were when the
// row was written, whatever the agent edits next, and a new path from a row puts them back.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupEnv, startDaemon, until, type Daemon, type TestEnv } from "./helpers";

let env: TestEnv;
let d: Daemon;
let dir: string;
let tab: string;

const git = (...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-C", dir, ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};
const write = (text: string) => writeFileSync(join(dir, "limiter.txt"), `${text}\n`);
const row = (text: string) => d.json(`/api/terminals/${tab}/journal`, { method: "POST", json: { concern: "limiter", kind: "decision", text } });

beforeAll(async () => {
  env = setupEnv();
  d = await startDaemon(env);
  await d.json("/api/workspaces/composio/tasks", { method: "POST", json: { id: "CP-1", repos: ["platform"], slug: "checkpoints" } });
  dir = join(env.workspace, "tasks", "CP-1", "platform");
  await until(() => existsSync(dir), 10000, "the task's repo");
  git("init", "-q", "-b", "main");
  write("start");
  git("add", "-A");
  git("commit", "-qm", "init");
  tab = (await d.json("/api/terminals", { method: "POST", json: { taskId: "CP-1", kind: "shell" } })).id;
});
afterAll(async () => {
  await d.stop();
  env.cleanup();
});

test("A32 a row's checkpoint holds the files as they were, not the edit right after it", async () => {
  for (const [n, text] of ["fixed window", "sliding window", "token bucket"].entries()) {
    write(text);
    await row(text);
    write(`half-done edit after ${text}`);
    expect(git("show", `refs/jin/checkpoints/CP-1/${n + 1}:limiter.txt`)).toBe(text);
  }
});

test("A32 a new path with files: restore puts them back, pins how they were, and leaves git's own state alone", async () => {
  writeFileSync(join(dir, "later.txt"), "added after #1\n");
  const head = git("rev-parse", "HEAD");
  const r = await d.json(`/api/terminals/${tab}/journal/branch`, { method: "POST", json: { row: 1, why: "edge bursts are fine", files: "restore" } });
  expect(r.reply).toContain("ok #4: a new path from #1, the files put back as they were there. Left behind: #2, #3.");
  expect(readFileSync(join(dir, "limiter.txt"), "utf8")).toBe("fixed window\n");
  expect(existsSync(join(dir, "later.txt"))).toBe(false);
  expect(git("show", "refs/jin/checkpoints/CP-1/4-before:limiter.txt")).toBe("half-done edit after token bucket");
  expect(git("show", "refs/jin/checkpoints/CP-1/4-before:later.txt")).toBe("added after #1");
  expect(git("rev-parse", "HEAD")).toBe(head);
});

test("A32 an agent tab asks you before files go back; keeping them does not ask", async () => {
  const ask = (files: string) => d.json("/api/hooks/claude", { method: "POST", json: { event: "PreToolUse", terminalId: tab, input: { tool_name: "mcp__workspace__branch_from", tool_input: { row: 1, why: "x", files } } } });
  expect(await ask("restore")).toMatchObject({ decision: "ask" });
  expect(await ask("keep")).not.toHaveProperty("decision");
});
