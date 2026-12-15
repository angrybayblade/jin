import type { JournalEntry, JournalRef, JournalView } from "@/lib/daemon";

/**
 * Demo data for the graph inspector (the dev page only): a two-day task adding rate limiting to
 * a public API, worked by a room (@designer, @engineer, @reviewer) and a terminal tab (Claude 1).
 * It has what the graph is for: decisions resting on findings, a milestone, a reviewer's
 * finding that forces a pivot, decisions replaced, two rows left resting on replaced ones, and a
 * path that did not work (the limiter moved into the gateway) that you went back from.
 */

type Row = [seq: number, concern: string | null, kind: JournalEntry["kind"], by: string, text: string, opts?: { why?: string; on?: number[]; replaces?: number; refs?: JournalRef[]; code?: boolean; back?: number; keep?: boolean }];

const f = (text: string): JournalRef => ({ type: "file", text });
const t = (text: string): JournalRef => ({ type: "test", text });
const id = (text: string): JournalRef => ({ type: "id", text });

const ROWS: Row[] = [
  [1, "limits & scope", "found", "@designer", "PLEN-142 asks for 100 requests/min per API key; enterprise keys exempt", { refs: [id("linear:PLEN-142")] }],
  [2, "limits & scope", "found", "@designer", "The CLI uploads in parallel: bursts of ~20 must pass (#api-team thread)", { refs: [id("slack:C04API/p1733821")] }],
  [3, "limits & scope", "decision", "@designer", "Limit per API key: 100/min sustained, bursts of 20", { why: "PLEN-142's number, plus the CLI's bursts", on: [1, 2] }],
  [4, "algorithm", "decision", "@designer", "Fixed-window counter per key per minute", { why: "simplest: one INCR per request", on: [3] }],
  [5, "storage", "found", "@engineer", "Redis already runs next to every API node (the session cache)", { refs: [f("infra/redis.tf")] }],
  [6, "storage", "decision", "@engineer", "Counters in the existing Redis: ratelimit:{key}:{minute}", { why: "no new service", on: [4, 5] }],
  [7, "limits & scope", "milestone", "@designer", "Spec agreed", { on: [3, 4, 6], refs: [id("doc:d7f3a91c20")] }],
  [8, "algorithm", "done", "@engineer", "Fixed-window middleware in api/middleware/ratelimit.ts", { on: [4, 6], refs: [f("api/middleware/ratelimit.ts"), f("api/server.ts")], code: true }],
  [9, "API errors", "decision", "@engineer", "429 with Retry-After (seconds) and X-RateLimit-* headers", { why: "what our SDKs already parse", on: [3] }],
  [10, "API errors", "done", "@engineer", "429 responses with Retry-After and X-RateLimit-Limit/Remaining", { on: [9], refs: [f("api/middleware/ratelimit.ts"), f("api/errors.ts")], code: true }],
  [11, null, "change", "Claude 1", "Changes without a journal entry", { refs: [f("sdk/src/retry.ts")], code: true }],
  [12, "tests", "done", "@engineer", "Unit tests for the window counter", { on: [8], refs: [t("bun test api/middleware/ratelimit.test.ts")], code: true }],
  [13, "tests", "found", "@reviewer", "A fixed window lets 2× the limit through at a minute edge: 200 requests in 2s passed", { why: "60 at :59, 100 at :00 — both windows say yes", refs: [t("bun test ratelimit.edge.test.ts")] }],
  [14, "algorithm", "pivot", "@engineer", "Move to a sliding window: fixed windows double the burst at their edges", { why: "#13 breaks the 20-burst rule of #3", on: [13, 3] }],
  [15, "algorithm", "decision", "@engineer", "Sliding-window log in a Redis sorted set per key", { why: "exact; memory is fine at 100/min", on: [14, 5], replaces: 4 }],
  [16, "storage", "decision", "@engineer", "Sorted set ratelimit:{key}, trimmed with ZREMRANGEBYSCORE, TTL 60s", { on: [15], replaces: 6 }],
  [17, "algorithm", "done", "@engineer", "Sliding-window middleware replaces the fixed window", { on: [15, 16], replaces: 8, refs: [f("api/middleware/ratelimit.ts")], code: true }],
  [18, "tests", "done", "@engineer", "Edge test: 200 requests across a minute edge, 100 pass", { on: [17, 13], refs: [t("bun test ratelimit.edge.test.ts")], code: true }],
  [19, "storage", "found", "Claude 1", "ZADD then ZCARD is two round trips: p99 +3ms under load", { on: [16], refs: [t("k6 run load/ratelimit.js")] }],
  [20, "storage", "decision", "Claude 1", "One Lua script per request: trim, count and add in one call", { why: "one round trip, and atomic", on: [16, 19] }],
  [21, "storage", "done", "Claude 1", "ratelimit.lua, loaded with SCRIPT LOAD at boot", { on: [20], refs: [f("api/redis/ratelimit.lua"), f("api/redis/index.ts")], code: true }],
  [22, "limits & scope", "found", "@designer", "Three enterprise customers burst to 500/min in their nightly sync", { refs: [id("linear:PLEN-142"), id("github:acme/api#4121")] }],
  [23, "limits & scope", "decision", "@designer", "Enterprise keys get a tier (1000/min) instead of an exemption", { why: "an exemption lets one broken client take the API down", on: [3, 22] }],
  [24, "API errors", "done", "@engineer", "Tier name in an X-RateLimit-Policy header", { on: [23, 10], refs: [f("api/middleware/ratelimit.ts")], code: true }],
  [25, null, "change", "@engineer", "Changes without a journal entry", { refs: [f("api/config/tiers.ts")], code: true }],
  [26, "tests", "done", "Claude 1", "Load test: 5k keys, p99 +0.8ms", { on: [21], refs: [t("k6 run load/ratelimit.js")] }],
  [27, "rollout", "decision", "@engineer", "Ship behind api_rate_limit, log-only for a week", { why: "see who would be limited before limiting them", on: [23] }],
  [28, "rollout", "done", "@engineer", "Flag wired: log-only mode logs would-be 429s", { on: [27], refs: [f("api/middleware/ratelimit.ts"), f("api/flags.ts")], code: true }],
  [29, "algorithm", "milestone", "@reviewer", "Limiter works end to end, tests green", { on: [17, 18, 21, 24, 26], refs: [id("github:acme/api#4188")] }],
  [30, "rollout", "found", "Claude 1", "Log-only day 1: two keys over the limit, both internal dashboards", { on: [28] }],
  [31, "rollout", "decision", "@engineer", "Move the limiter into the API gateway, out of the app", { why: "one limiter for every service behind it", on: [29] }],
  [32, "rollout", "done", "@engineer", "Envoy rate-limit filter in front of the API; middleware removed", { on: [31], refs: [f("gateway/envoy.yaml"), f("api/middleware/ratelimit.ts")], code: true }],
  [33, "rollout", "found", "@reviewer", "The gateway limits before auth runs: it sees IPs, not API keys", { why: "tiers (#23) need the key", on: [32, 23], refs: [t("k6 run load/gateway.js")] }],
  [34, "rollout", "pivot", "you", "Went back to #30: Log-only day 1: two keys over the limit, both internal dashboards", { why: "the gateway cannot see keys; the limiter stays in the app", back: 30 }],
];

/** A made-up commit per change, carried forward while nothing changes. */
const sha = (seq: number, repo: string) => {
  let h = 2166136261 ^ seq;
  for (const c of repo) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Array.from({ length: 5 }, (_, i) => ((h >>> (i * 3)) ^ (seq * 2654435761 + i * 40503)) >>> 0)
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
};

/** Going back in the demo (from the inspector): a pivot row after the story's rows, per time. */
export type DemoBack = { to: number; why: string; restore: boolean };

export function demoJournal(backs: DemoBack[] = [], start = Date.parse("2026-12-10T09:05:00Z")): JournalView {
  const idOf = (seq: number) => `demo-${String(seq).padStart(2, "0")}`;
  const all: Row[] = [...ROWS];
  for (const b of backs) {
    const target = all.find((r) => r[0] === b.to)!;
    all.push([all.length + 1, target[1] ?? "direction", "pivot", "you", `${b.restore ? "Went back to" : "Branched from"} #${b.to}: ${target[4]}`.slice(0, 300), { why: b.why || undefined, back: b.to, keep: !b.restore }]);
  }
  const replaced = new Map(all.filter((r) => r[5]?.replaces).map((r) => [r[5]!.replaces!, r[0]]));
  let code: Record<string, string> = { api: sha(0, "api"), sdk: sha(0, "sdk") };
  const codeAt = new Map<number, Record<string, string>>();
  const rows: JournalEntry[] = all.map(([seq, concern, kind, by, text, o = {}]) => {
    // Going back puts the code as it was there; branching keeping the files, a new checkpoint of them.
    if (o.back && !o.keep) code = { ...codeAt.get(o.back)! };
    else if (o.back) code = { ...code, api: sha(seq, "api") };
    if (o.code) {
      const repo = o.refs?.some((r) => r.text.startsWith("sdk/")) ? "sdk" : "api";
      code = { ...code, [repo]: sha(seq, repo) };
    }
    codeAt.set(seq, code);
    return {
      id: idOf(seq),
      taskId: "PLEN-142",
      session: by,
      concern,
      kind,
      text,
      why: o.why ?? null,
      refs: o.refs ?? [],
      at: new Date(start + seq * 47 * 60_000).toISOString(),
      level: "task",
      status: replaced.has(seq) ? "superseded" : "active",
      supersedes: o.replaces ? idOf(o.replaces) : null,
      seq,
      dependsOn: (o.on ?? []).map(idOf),
      code: { ...code },
      parent: o.back ?? (seq > 1 ? seq - 1 : null),
    };
  });
  // The current path, as the daemon reads it: back from the latest row through parents; the rest is left behind.
  const on = new Set<number>();
  for (let s: number | null | undefined = rows.length; s && !on.has(s); s = rows[s - 1]!.parent) on.add(s);
  for (const r of rows) if (!on.has(r.seq!)) r.off = true;
  // Replaced only by rows left behind: it counts again.
  for (const r of rows) if (r.status === "superseded" && rows.filter((x) => x.supersedes === r.id).every((x) => x.off)) r.status = "active";
  // Stale, as the daemon reads it: an active row resting directly on a replaced one.
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const s = r.status === "active" && !r.off ? (r.dependsOn ?? []).filter((d) => byId.get(d)?.status !== "active") : [];
    if (s.length) r.stale = s;
  }
  const concerns = [...new Set(rows.filter((r) => r.concern).map((r) => r.concern!))].map((name) => {
    const entries = rows.filter((r) => r.concern === name);
    return { name, startedAt: entries[0]!.at, lastAt: entries.at(-1)!.at, entries };
  });
  return { concerns, unjournaled: rows.filter((r) => !r.concern) };
}
