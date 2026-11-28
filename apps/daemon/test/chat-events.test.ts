import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { forChat, inputKey, type SessionEvent } from "../src/sessions";

const ev = (seq: number, kind: string, payload: Record<string, unknown>): SessionEvent => ({ seq, sessionId: "s", kind, payload, at: "t" });

test("the chat view keeps what a tool's row shows and the whole input's hash", () => {
  const write = { file_path: "/w/a.ts", content: "x".repeat(50_000) };
  const bash = { command: `echo ${"y".repeat(900)}`, description: "long" };
  const out = forChat([
    ev(1, "prompt", { text: "go" }),
    ev(2, "tool.requested", { tool: "Write", input: write }),
    ev(3, "approval.requested", { approvalId: "a1", tool: "Write", input: write, reason: "edits" }),
    ev(4, "tool.allowed", { tool: "Write", input: write }),
    ev(5, "tool.started", { id: "t1", tool: "Write", input: write }),
    ev(6, "tool.result", { id: "t1", isError: false, output: "z".repeat(10_000) }),
    ev(7, "tool.requested", { tool: "Bash", input: bash }),
    ev(8, "tool.allowed", { tool: "Bash", input: bash }),
    ev(9, "tool.denied", { tool: "Bash", input: bash, reason: "no", by: "user" }),
    ev(10, "message", { text: "done" }),
  ]);
  // tool.started is not shown; a go-ahead with no approval before it changes nothing
  expect(out.map((e) => e.seq)).toEqual([1, 2, 3, 4, 6, 7, 9, 10]);
  const by = Object.fromEntries(out.map((e) => [e.seq, e.payload]));
  expect(by[2]!.input).toEqual({ _key: inputKey(write), file_path: "/w/a.ts" });
  expect(by[3]).toEqual({ approvalId: "a1", tool: "Write", input: { _key: inputKey(write) }, reason: "edits" });
  expect(by[4]!.input).toEqual({ _key: inputKey(write) });
  expect(by[6]).toEqual({ id: "t1", isError: false });
  expect(by[7]!.input.command).toHaveLength(200);
  expect(by[7]!.input._key).toBe(inputKey(bash));
  expect(by[9]).toEqual({ tool: "Bash", input: { _key: inputKey(bash) }, reason: "no", by: "user" });
  expect(by[10]).toEqual({ text: "done" });
  expect(JSON.stringify(out).length).toBeLessThan(1_500);
});

test("a finished turn's work is folded to its range; its prompt, chips, answer and end stay", () => {
  const out = forChat([
    ev(1, "session.started", { harness: "claude" }),
    ev(2, "prompt", { text: "first" }),
    ev(3, "harness.started", { harness: "claude" }),
    ev(4, "tool.requested", { tool: "Read", input: { file_path: "/a" } }),
    ev(5, "tool.allowed", { tool: "Read", input: { file_path: "/a" } }),
    ev(6, "message", { text: "looking" }),
    ev(7, "prompt.mentions", { mentions: [{ ref: "x" }] }),
    ev(8, "tool.result", { id: "t1", isError: false }),
    ev(9, "message", { text: "the answer" }),
    ev(10, "result", { turns: 1 }),
    ev(11, "session.idle", {}),
    ev(12, "prompt", { text: "second" }),
    ev(13, "tool.requested", { tool: "Bash", input: { command: "rm -rf /" } }),
    ev(14, "tool.denied", { tool: "Bash", input: { command: "rm -rf /" }, reason: "no", by: "policy" }),
    ev(15, "session.failed", { error: "stopped" }),
    ev(16, "prompt", { text: "third, running" }),
    ev(17, "tool.requested", { tool: "Grep", input: { pattern: "x" } }),
  ]);
  expect(out.map((e) => `${e.seq}:${e.kind}`)).toEqual([
    "1:session.started",
    "2:prompt",
    "7:prompt.mentions",
    "3:turn.work",
    "9:message",
    "11:session.idle",
    "12:prompt",
    "13:turn.work",
    "15:session.failed",
    "16:prompt",
    "17:tool.requested",
  ]);
  expect(out[3]!.payload).toEqual({ from: 3, to: 10, needsYou: false });
  expect(out[7]!.payload).toEqual({ from: 13, to: 14, needsYou: true }); // a denial in it
});

test("a turn with nothing to fold, or an approval left open, is told apart", () => {
  const plain = forChat([ev(1, "prompt", { text: "hi" }), ev(2, "message", { text: "hello" }), ev(3, "session.idle", {})]);
  expect(plain.map((e) => e.kind)).toEqual(["prompt", "message", "session.idle"]);
  const open = forChat([
    ev(1, "prompt", { text: "go" }),
    ev(2, "tool.requested", { tool: "Write", input: { file_path: "/b" } }),
    ev(3, "approval.requested", { approvalId: "a", tool: "Write", input: { file_path: "/b" } }),
    ev(4, "session.idle", {}),
  ]);
  expect(open.find((e) => e.kind === "turn.work")!.payload.needsYou).toBe(true);
});

test("the web hashes an input the same way (Transcript.tsx matches rows by it)", () => {
  const body = (file: string) => {
    const src = readFileSync(join(import.meta.dir, "..", "..", file), "utf8");
    const at = src.indexOf("function inputKey(input: unknown): string {");
    expect(at).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("\n}\n", at));
  };
  expect(body("web/src/components/Transcript.tsx")).toBe(body("daemon/src/sessions.ts"));
  expect(inputKey(undefined)).toBe(inputKey({}));
  expect(inputKey({ a: 1 })).not.toBe(inputKey({ a: 2 }));
});
