import { expect, test } from "bun:test";
import { type Conversation, githubRef, githubThreads, linearThreads, quoteReply, validBody, validId } from "../src/comments";
import { Router } from "../src/http";
import { linkRoutes, type Reply, type TaskLink } from "../src/links";

const bot = { login: "coderabbitai", __typename: "Bot" };
const me = { login: "viraj", __typename: "User" };

test("a pull request's conversation as threads: review threads resolve and take replies, newest activity first", () => {
  const data = {
    data: {
      repository: {
        pullRequest: {
          id: "PR_1",
          comments: { nodes: [{ id: "IC_1", author: bot, body: "Summary by CodeRabbit", createdAt: "2026-11-20T10:00:00Z", url: "u/c1" }] },
          reviews: {
            nodes: [
              // Only holds its threads: not one of its own.
              { id: "R_1", author: me, body: "", state: "COMMENTED", submittedAt: "2026-11-20T11:00:00Z" },
              // A verdict with no words still shows.
              { id: "R_2", author: { login: "reviewer" }, body: "", state: "APPROVED", submittedAt: "2026-11-22T09:00:00Z", url: "u/r2" },
            ],
          },
          reviewThreads: {
            nodes: [
              {
                id: "RT_1",
                isResolved: false,
                isOutdated: true,
                path: "src/a.ts",
                line: null,
                originalLine: 12,
                viewerCanResolve: true,
                viewerCanUnresolve: false,
                viewerCanReply: true,
                comments: {
                  nodes: [
                    { id: "C_1", author: me, body: "rename this", createdAt: "2026-11-20T11:00:00Z" },
                    { id: "C_2", author: { login: "reviewer" }, body: "done", createdAt: "2026-11-21T08:00:00Z" },
                  ],
                },
              },
              { id: "RT_2", isResolved: true, path: "src/b.ts", line: 4, viewerCanResolve: false, viewerCanUnresolve: true, viewerCanReply: true, comments: { nodes: [{ id: "C_3", author: bot, body: "nit", createdAt: "2026-11-19T09:00:00Z" }] } },
            ],
          },
        },
      },
    },
  };
  const c = githubThreads(data);
  expect(c.subject).toBe("PR_1");
  expect(c.threads.map((t) => `${t.id}:${t.kind}`)).toEqual(["R_2:review", "RT_1:thread", "IC_1:comment", "RT_2:thread"]);
  expect(c.threads[1]).toMatchObject({ path: "src/a.ts", line: 12, outdated: true, resolved: false, canResolve: true, canReply: true, bot: false, at: "2026-11-21T08:00:00Z" });
  expect(c.threads[1]!.comments.map((x) => x.by)).toEqual(["viraj", "reviewer"]);
  // Resolved: whether it can be unresolved decides.
  expect(c.threads[3]).toMatchObject({ resolved: true, canResolve: true, bot: true });
  expect(c.threads[0]).toMatchObject({ state: "APPROVED", resolved: null, canReply: false, comments: [{ by: "reviewer", text: "" }] });
  expect(c.threads[2]).toMatchObject({ kind: "comment", canReply: true, resolved: null, canResolve: false });
  expect(githubThreads({ data: { repository: { issue: { id: "I_1", comments: { nodes: [{ id: "IC_9", author: null, body: "hi", createdAt: "2026-11-01T00:00:00Z" }] } } } } })).toMatchObject({ subject: "I_1", threads: [{ id: "IC_9", comments: [{ by: "ghost" }] }] });
  expect(githubThreads({ data: { repository: null } })).toEqual({ threads: [], subject: null });
});

test("a Linear issue's threads: each top-level comment with its replies; resolved when its first comment is", () => {
  const c = linearThreads({
    data: {
      issue: {
        id: "uuid-issue",
        comments: {
          nodes: [
            { id: "c-root", body: "first", createdAt: "2026-11-01T00:00:00Z", url: "l/a", resolvedAt: "2026-11-03T00:00:00Z", parent: null, user: { displayName: "viraj" } },
            { id: "c-reply", body: "second", createdAt: "2026-11-02T00:00:00Z", url: "l/b", parent: { id: "c-root" }, user: null, botActor: { name: "GitHub" } },
            { id: "c-other", body: "later", createdAt: "2026-11-05T00:00:00Z", parent: null, user: { name: "Abir" } },
          ],
        },
      },
    },
  });
  expect(c.subject).toBe("uuid-issue");
  expect(c.threads.map((t) => t.id)).toEqual(["c-other", "c-root"]);
  expect(c.threads[1]).toMatchObject({ kind: "thread", resolved: true, canResolve: true, canReply: true, at: "2026-11-02T00:00:00Z" });
  expect(c.threads[1]!.comments).toMatchObject([{ id: "c-root", by: "viraj", bot: false }, { id: "c-reply", by: "GitHub", bot: true }]);
  expect(linearThreads({ data: { issue: null } })).toEqual({ threads: [], subject: null });
});

test("pull requests and issues on GitHub are told apart; ids and replies are checked; a quoted reply names who it answers", () => {
  expect(githubRef("https://github.com/composiohq/platform/pull/14680/files")).toEqual({ owner: "composiohq", repo: "platform", number: 14680, pr: true });
  expect(githubRef("https://github.com/acme/api/issues/7")).toEqual({ owner: "acme", repo: "api", number: 7, pr: false });
  expect(githubRef("https://linear.app/acme/issue/ENG-1")).toBeNull();
  expect(validId("PRRT_kwDOAbc123")).toBe(true);
  expect(validId('x"){ delete }')).toBe(false);
  expect(validBody("  ")).toBe(false);
  expect(validBody("x".repeat(20_001))).toBe(false);
  expect(quoteReply({ by: "anshu", text: "line one\n\nline two\nthree\nfour" }, " agreed ")).toBe("> line one\n> line two\n> three\n\n@anshu agreed");
});

test("a task's links: events say which link they are about; threads are read, resolved and answered only for what it follows", async () => {
  const link = (key: string, kind: TaskLink["kind"]): TaskLink => ({ taskId: "T-1", key, kind, url: null, label: key, since: null, how: "manual", addedAt: "2026-11-01T00:00:00Z" });
  const links = [link("github:acme/api#1", "github"), link("notion:abc", "notion")];
  const did: string[] = [];
  const router = new Router();
  linkRoutes(router, {
    links: {} as never,
    linksOf: () => links,
    feedItems: async () => [{ id: "f1", thread: { key: "github:acme/api#1" }, receivedAt: "2026-11-02T00:00:00Z" }] as never,
    changed: () => {},
    comments: {
      read: async (l) => (did.push(`read ${l.key}`), l.kind === "github" ? ({ threads: [], subject: "PR_1" } satisfies Conversation) : null),
      resolve: async (l, thread, resolved) => void did.push(`resolve ${l.key} ${thread} ${resolved}`),
      reply: async (l, r: Reply) => void did.push(`reply ${l.key} ${r.kind} ${r.thread} ${r.body}${r.to ? ` to ${r.to.by}` : ""}`),
    },
  });
  const call = async (method: "GET" | "POST", path: string, json?: unknown) => {
    const url = new URL(path, "http://x");
    const m = router.match(method, url.pathname)!;
    try {
      const res = await m.handler(new Request(url, { method, ...(json ? { body: JSON.stringify(json) } : {}) }), m.params, url);
      return { status: res.status, body: (await res.json()) as any };
    } catch (err) {
      return { status: (err as { status: number }).status, body: null };
    }
  };
  const key = "github:acme/api#1";
  expect((await call("GET", "/api/tasks/T-1/activity")).body.items).toMatchObject([{ id: "f1", links: [key] }]);
  expect((await call("GET", `/api/tasks/T-1/comments?key=${encodeURIComponent(key)}`)).body).toEqual({ conversation: { threads: [], subject: "PR_1" } });
  expect((await call("GET", "/api/tasks/T-1/comments?key=notion:abc")).body).toEqual({ conversation: null });
  expect((await call("GET", "/api/tasks/T-1/comments?key=github:other#2")).status).toBe(404);
  expect((await call("POST", "/api/tasks/T-1/comments/resolve", { key, thread: "PRRT_abcd", resolved: false })).status).toBe(200);
  expect((await call("POST", "/api/tasks/T-1/comments/reply", { key, thread: "PRRT_abcd", kind: "thread", body: "on it" })).status).toBe(200);
  expect((await call("POST", "/api/tasks/T-1/comments/reply", { key, thread: "IC_abcd", kind: "comment", subject: "PR_1", body: "thanks", to: { by: "anshu", text: "x" } })).status).toBe(200);
  // Refused: no words, a thread id that is not one, a conversation reply with nowhere to go, a link the task does not follow.
  expect((await call("POST", "/api/tasks/T-1/comments/reply", { key, thread: "PRRT_abcd", kind: "thread", body: " " })).status).toBe(400);
  expect((await call("POST", "/api/tasks/T-1/comments/resolve", { key, thread: "x y" })).status).toBe(400);
  expect((await call("POST", "/api/tasks/T-1/comments/reply", { key, thread: "IC_abcd", kind: "comment", body: "hi" })).status).toBe(400);
  expect((await call("POST", "/api/tasks/T-1/comments/resolve", { key: "github:other#2", thread: "PRRT_abcd" })).status).toBe(404);
  expect(did).toEqual([`read ${key}`, "read notion:abc", `resolve ${key} PRRT_abcd false`, `reply ${key} thread PRRT_abcd on it`, `reply ${key} comment IC_abcd thanks to anshu`]);
});
