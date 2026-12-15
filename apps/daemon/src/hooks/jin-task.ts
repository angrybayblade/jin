#!/usr/bin/env bun
// `jin-task`: what Claude Code (or you) can run inside a jin task's terminal.
//   jin-task attach-pr <url>   attach a pull request to this task
//   jin-task prs               list the task's pull requests
//   jin-task spawn <ID> --repos a,b --slug "..." [--prompt "..."] [--type bug] [--no-setup]
//                              split part of the work into a sub-task (own branch and PR)
//   jin-task subtasks          the sub-tasks spawned from this task, and how they are doing
//   jin-task context           the task's context: its PRs, what it follows (Slack threads and
//                              channels, Notion pages, its Linear issue) and the latest on each
//   jin-task doc <id>          a jin doc (a spec, an RFC) the task links, as markdown
//   jin-task mcp               the "workspace" MCP server for coding agents (stdio): `journal`, `task_journal`, `branch_from`, `task_context`, `read_doc`, `memory_search`
// The terminal names the task (JIN_TERMINAL_ID, set by jin); the daemon's token is in JIN_HOME.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const [cmd, arg] = argv;
/** --name value (or --name=value) from the command line. */
const flag = (name: string): string | undefined => {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = argv[i]!;
  return a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[i + 1];
};
const terminal = process.env.JIN_TERMINAL_ID;
const fail = (msg: string): never => {
  process.stderr.write(`jin-task: ${msg}\n`);
  process.exit(1);
};
if (!terminal) fail("not inside a jin terminal (JIN_TERMINAL_ID is not set)");

const home = process.env.JIN_HOME ?? join(homedir(), ".jin");
let daemon: { host: string; port: number; token: string };
try {
  daemon = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"));
} catch {
  fail("jin's daemon is not running");
}
const call = async (method: string, path: string, payload?: unknown) => {
  const res = await fetch(`http://${daemon.host}:${daemon.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
    body: payload ? JSON.stringify(payload) : undefined,
  }).catch((e) => fail(`could not reach jin's daemon: ${e.message}`));
  const text = await res.text();
  if (!res.ok) fail((JSON.parse(text || "{}") as { error?: string }).error ?? `daemon answered ${res.status}`);
  return JSON.parse(text);
};

/** The task's context, as text (also the task_context tool's answer). */
const context = async (): Promise<{ ok: string } | { error: string }> => {
  try {
    const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/context`, { headers: { authorization: `Bearer ${daemon.token}` } });
    const text = await res.text();
    if (!res.ok) return { error: (JSON.parse(text || "{}") as { error?: string }).error ?? `jin answered ${res.status}` };
    return { ok: text };
  } catch (e) {
    return { error: `could not reach jin: ${(e as Error).message}` };
  }
};

/** A jin doc as markdown (docs live on jin's home; this machine's daemon fetches it). */
const readDoc = async (id: string): Promise<{ ok: string } | { error: string }> => {
  try {
    const res = await fetch(`http://${daemon.host}:${daemon.port}/api/task-docs/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${daemon.token}` } });
    const text = await res.text();
    if (!res.ok) return { error: (JSON.parse(text || "{}") as { error?: string }).error ?? `jin answered ${res.status}` };
    return { ok: text };
  } catch (e) {
    return { error: `could not reach jin: ${(e as Error).message}` };
  }
};

/** The task's room, for this tab (once the user added it): its threads, what is unread, recent, search, and posting. */
const room = async (method: "GET" | "POST", path: string, payload?: unknown): Promise<{ ok: string } | { error: string }> => {
  try {
    const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/room/${path}`, {
      method,
      headers: { authorization: `Bearer ${daemon.token}`, ...(payload ? { "content-type": "application/json" } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const text = await res.text();
    if (!res.ok) return { error: (JSON.parse(text || "{}") as { error?: string }).error ?? `jin answered ${res.status}` };
    return { ok: text };
  } catch (e) {
    return { error: `could not reach jin: ${(e as Error).message}` };
  }
};
const q = (o: Record<string, string | number | boolean | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, v === true ? "1" : String(v)])).toString();
const roomCall = (name: string, a: Record<string, unknown>) => {
  const thread = a.thread === undefined ? undefined : Number(a.thread);
  if (name === "room_threads") return room("GET", "threads");
  if (name === "room_unread") return room("GET", `unread?${q({ thread })}`);
  if (name === "room_recent") return room("GET", `recent?${q({ thread, n: a.n === undefined ? undefined : Number(a.n) })}`);
  if (name === "room_search") return room("GET", `search?${q({ q: String(a.query ?? ""), regex: Boolean(a.regex), thread })}`);
  if (name === "room_post") return room("POST", "posts", { thread, text: String(a.text ?? "") });
  return null;
};

type PR = { url: string; title: string | null; state: string | null; draft: boolean };
const line = (p: PR) => `${p.url}  ${p.draft ? "draft" : (p.state ?? "").toLowerCase()}  ${p.title ?? ""}`.trim();

if (cmd === "mcp") {
  await serveMcp();
} else if (cmd === "context") {
  const r = await context();
  if ("error" in r) fail(r.error);
  else console.log(r.ok);
} else if (cmd === "room") {
  // jin-task room threads | unread [thread] | recent <thread> [n] | search <words> [--regex] [--thread n] | post <thread> <text>
  const [sub, a1, ...rest] = argv.slice(1);
  const job = sub === "threads" ? roomCall("room_threads", {})
    : sub === "unread" ? roomCall("room_unread", { thread: a1 })
    : sub === "recent" && a1 ? roomCall("room_recent", { thread: a1, n: rest[0] })
    : sub === "search" && a1 ? roomCall("room_search", { query: [a1, ...rest.filter((r) => !r.startsWith("--") && r !== flag("thread"))].join(" "), regex: argv.includes("--regex"), thread: flag("thread") })
    : sub === "post" && a1 && rest.length ? roomCall("room_post", { thread: a1, text: rest.join(" ") })
    : null;
  if (!job) fail("usage: jin-task room threads | unread [thread] | recent <thread> [n] | search <words> [--regex] [--thread n] | post <thread> <text>");
  const r = await job!;
  if ("error" in r) fail(r.error);
  else console.log(r.ok);
} else if (cmd === "doc") {
  if (!arg) fail("usage: jin-task doc <doc id>");
  const r = await readDoc(arg!);
  if ("error" in r) fail(r.error);
  else console.log(r.ok);
} else if (cmd === "attach-pr") {
  if (!arg) fail("usage: jin-task attach-pr <pull request url>");
  const pr = (await call("POST", `/api/terminals/${terminal}/prs`, { url: arg })) as PR;
  console.log(`attached to the task: ${line(pr)}`);
} else if (cmd === "prs") {
  const prs = (await call("GET", `/api/terminals/${terminal}/prs`)) as PR[];
  console.log(prs.length ? prs.map(line).join("\n") : "no pull requests attached to this task");
} else if (cmd === "spawn") {
  const repos = (flag("repos") ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  const slug = flag("slug");
  if (!arg || arg.startsWith("--") || !repos.length || !slug) fail('usage: jin-task spawn <ID> --repos <repo,repo> --slug "<short title>" [--prompt "<what to do>"] [--type bug] [--no-setup]');
  const r = (await call("POST", `/api/terminals/${terminal}/subtasks`, { id: arg, repos, slug, prompt: flag("prompt"), type: flag("type"), setup: !argv.includes("--no-setup") })) as { taskId: string; parent: string };
  console.log(`sub-task ${r.taskId} of ${r.parent} is being set up; Claude Code opens there${flag("prompt") ? " with your prompt" : ""} once it is ready. Check on it with: jin-task subtasks`);
} else if (cmd === "subtasks") {
  type Sub = { id: string; title: string | null; state: string; error: string | null; claude: string | null; pullRequests: { url: string; state: string | null; checks: string | null }[] };
  const subs = (await call("GET", `/api/terminals/${terminal}/subtasks`)) as Sub[];
  if (!subs.length) console.log("no sub-tasks spawned from this task");
  for (const s of subs) {
    console.log(`${s.id}  ${s.state}${s.claude ? `  claude: ${s.claude}` : ""}  ${s.title ?? ""}`.trim());
    if (s.error) console.log(`  error: ${s.error}`);
    for (const p of s.pullRequests) console.log(`  ${p.url}  ${(p.state ?? "").toLowerCase()}${p.checks ? `  checks ${p.checks}` : ""}`);
  }
} else {
  console.log(
    'usage:\n  jin-task context           the task\'s PRs, what it follows, and the latest on each\n  jin-task attach-pr <url>   attach a pull request to this task\n  jin-task prs               list the task\'s pull requests\n  jin-task spawn <ID> --repos a,b --slug "..." [--prompt "..."] [--type bug] [--no-setup]\n                             split part of the work into a sub-task\n  jin-task subtasks          the sub-tasks spawned from this task\n  jin-task doc <id>          a jin doc the task links, as markdown\n  jin-task room threads|unread|recent|search|post   the task\'s room (once the user added this tab)',
  );
  process.exit(cmd ? 1 : 0);
}

/**
 * jin's MCP server over stdio (newline-delimited JSON-RPC), started by Claude Code in a task:
 * `journal`, that records a decision, finished work or a finding under a concern (replies are
 * a word or two, so it costs almost no context); `task_journal` and `branch_from`, to walk the
 * journal as a graph and start a new path from an earlier row; and the task's context, docs,
 * memory and room.
 */
async function serveMcp() {
  // (Its description is journal.ts's JOURNAL_TOOL, plus what a tab records for itself; this script loads nothing from jin.)
  const TOOL = {
    name: "journal",
    description:
      "Record one line in the task's work journal, which the user and the task's other agents read. Each row is a checkpoint, numbered #n: a decision (with why), work done, a finding, a milestone the work reached (\"spec agreed\", \"tests green\") or a pivot (a change of direction, with why). File it under a short concern label (reuse existing labels). depends_on: the rows it rests on, by #n (the finding a decision follows from, the decision a piece of work carries out), so a later change to them flags this one. supersedes: the row it replaces. Files, commits and tests are recorded automatically. Call it alongside your next tool call; it replies \"ok #n\", and names the rows to revisit when you replace one others rest on.",
    inputSchema: {
      type: "object",
      properties: {
        concern: { type: "string", description: 'short label for one area of the work, e.g. "rate limiter"' },
        kind: { type: "string", enum: ["decision", "done", "found", "milestone", "pivot"] },
        text: { type: "string", description: "one line" },
        why: { type: "string", description: "for decisions and pivots: the reason, one line" },
        depends_on: { type: "array", items: { type: "integer" }, description: "the rows this one rests on, by number (e.g. [3, 7])" },
        supersedes: { type: "integer", description: "the row this one replaces, by number" },
      },
      required: ["concern", "kind", "text"],
    },
  };
  const CONTEXT_TOOL = {
    name: "task_context",
    description:
      "The task's context as it is now: its pull requests (state, checks, review), what it follows (its Linear issue, Slack threads and channels, Notion pages, each with how to read it in full) and the latest on each, one line per event. Call it when the work depends on a discussion, a ticket or a doc, or to see what changed; then read only what you need in full with the Slack, Linear, Notion tools or gh.",
    inputSchema: { type: "object", properties: {} },
  };
  // The journal as a graph: one row in full, and a new path from an earlier one (journal.ts BRANCH_TOOL's text).
  const ROW_TOOL = {
    name: "task_journal",
    description:
      "Read one row of the task's work journal in full, by its number (#n), replaced or left-behind rows too: its history (what it replaced, what replaced it, why), what it rests on, what rests on it all the way down, and the code at it (a commit per repo, to compare with or take files back from). task_context has the whole journal.",
    inputSchema: { type: "object", properties: { row: { type: "integer", description: "the row's number" } }, required: ["row"] },
  };
  const BRANCH_TOOL = {
    name: "branch_from",
    description:
      "Start a new path in this task from an earlier row of its journal (#n): to backtrack on a decision, or to try another way from a point that worked. A pivot row records it; the rows after #n on the current path are left behind (kept, marked; what they found may still hold), and every agent reads where the task went. files: \"keep\" (default) leaves the files as they are, for you to rework (task_journal gives the commit to compare with or take files back from); \"restore\" puts the task's files back as they were at #n (the user approves it first; how they are now is pinned, so nothing is lost; other agents must not be mid-turn). To revive a replaced choice, branch from it (it counts again on the new path; everything after it is left behind) or, to keep the later work, restate it with journal and supersedes.",
    inputSchema: {
      type: "object",
      properties: {
        row: { type: "integer", description: "the earlier row to start from" },
        why: { type: "string", description: "why this path, one line (every agent reads it)" },
        files: { type: "string", enum: ["keep", "restore"], description: '"keep" (default) or "restore" (the files as they were at the row; the user approves)' },
      },
      required: ["row", "why"],
    },
  };
  const DOC_TOOL = {
    name: "read_doc",
    description: "Read one of the user's docs (a spec, RFC or design note kept in their workspace) as markdown, by its id. task_context lists the docs this task follows.",
    inputSchema: { type: "object", properties: { docId: { type: "string" } }, required: ["docId"] },
  };
  const MEMORY_TOOL = {
    name: "memory_search",
    description: "Search long-term memory: what earlier tasks in this workspace decided and learned, kept when they finished (decisions with reasons, facts with platform ids, task summaries). Search before a decision that may have been made before.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "words to find" } }, required: ["query"] },
  };
  // The task's room: the same five tools its agents have, for this tab once the user added it.
  const thread = { type: "integer", minimum: 1, description: "the thread's number (#1 is General)" };
  const ROOM_TOOLS = [
    { name: "room_threads", description: "List the task's room threads: each with its number, title, description and rules (what may and may not be discussed in it), whether it is closed, and how many messages are unread for you. Works once the user added this tab to the room.", inputSchema: { type: "object", properties: {} } },
    { name: "room_unread", description: "Read the room messages you have not read, in one thread or every thread; each thread's rules come first. Handing them to you marks them read, so the next call returns only what is new. At most 30 at a time; it says when there are more.", inputSchema: { type: "object", properties: { thread } } },
    { name: "room_recent", description: "Read the last n messages of a room thread (20 unless given), yours included, with its rules first. Does not change what is unread for you.", inputSchema: { type: "object", properties: { thread, n: { type: "integer", minimum: 1, maximum: 100 } }, required: ["thread"] } },
    { name: "room_search", description: "Search the room's messages, in one thread or all: by words (every word, any order), or with regex: true by a regular expression (case-insensitive). Newest matches, grouped by thread.", inputSchema: { type: "object", properties: { query: { type: "string" }, regex: { type: "boolean" }, thread }, required: ["query"] } },
    { name: "room_post", description: "Post a message in a room thread, as you, within its rules (a reply, a review, an answer to a finding). Naming one of the room's agents (@handle) asks the user to let it take a turn on your post; another tab you name is only marked. A closed thread takes no posts.", inputSchema: { type: "object", properties: { thread, text: { type: "string" } }, required: ["thread", "text"] } },
  ];
  const memorySearch = async (q: string): Promise<{ ok: string } | { error: string }> => {
    try {
      const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/memory-search?q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${daemon.token}` } });
      const text = await res.text();
      if (!res.ok) return { error: (JSON.parse(text || "{}") as { error?: string }).error ?? `jin answered ${res.status}` };
      return { ok: text };
    } catch (e) {
      return { error: `could not reach jin: ${(e as Error).message}` };
    }
  };
  const rowText = async (row: string): Promise<{ ok: string } | { error: string }> => {
    try {
      const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/journal/row?row=${encodeURIComponent(row)}`, { headers: { authorization: `Bearer ${daemon.token}` } });
      const text = await res.text();
      if (!res.ok) return { error: (JSON.parse(text || "{}") as { error?: string }).error ?? `jin answered ${res.status}` };
      return { ok: text };
    } catch (e) {
      return { error: `could not reach jin: ${(e as Error).message}` };
    }
  };
  const branchFrom = async (args: unknown): Promise<{ ok: string } | { error: string }> => {
    try {
      const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/journal/branch`, {
        method: "POST",
        headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
      const j = (await res.json().catch(() => ({}))) as { reply?: string; error?: string };
      return res.ok ? { ok: j.reply ?? "ok" } : { error: j.error ?? `jin answered ${res.status}` };
    } catch (e) {
      return { error: `could not reach jin: ${(e as Error).message}` };
    }
  };
  const send = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const answer = async (m: { id?: number | string; method?: string; params?: any }) => {
    if (m.id === undefined) return; // a notification
    if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "workspace", version: "1" } } });
    if (m.method === "ping") return send({ jsonrpc: "2.0", id: m.id, result: {} });
    if (m.method === "tools/list") return send({ jsonrpc: "2.0", id: m.id, result: { tools: [TOOL, ROW_TOOL, BRANCH_TOOL, CONTEXT_TOOL, DOC_TOOL, MEMORY_TOOL, ...ROOM_TOOLS] } });
    if (m.method === "tools/call") {
      const text = await (async () => {
        if (m.params?.name === "task_context") return context();
        if (m.params?.name === "read_doc") return readDoc(String(m.params?.arguments?.docId ?? ""));
        if (m.params?.name === "memory_search") return memorySearch(String(m.params?.arguments?.query ?? ""));
        if (m.params?.name === "task_journal") return rowText(String(m.params?.arguments?.row ?? ""));
        if (m.params?.name === "branch_from") return branchFrom(m.params?.arguments ?? {});
        const inRoom = roomCall(String(m.params?.name ?? ""), m.params?.arguments ?? {});
        if (inRoom) return inRoom;
        if (m.params?.name !== "journal") return { error: `unknown tool ${m.params?.name}` };
        try {
          const res = await fetch(`http://${daemon.host}:${daemon.port}/api/terminals/${terminal}/journal`, {
            method: "POST",
            headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
            body: JSON.stringify(m.params?.arguments ?? {}),
          });
          const j = (await res.json().catch(() => ({}))) as { reply?: string; error?: string };
          return res.ok ? { ok: j.reply ?? "ok" } : { error: j.error ?? `jin answered ${res.status}` };
        } catch (e) {
          return { error: `could not reach jin: ${(e as Error).message}` };
        }
      })();
      return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" in text ? text.ok : text.error }], ...("error" in text ? { isError: true } : {}) } });
    }
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
  };
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        await answer(JSON.parse(line));
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      }
    }
  }
}
