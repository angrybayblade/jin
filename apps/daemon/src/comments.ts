/**
 * The conversation on what a task follows, as threads: a pull request's review threads (on a file
 * and line; they resolve and take replies), its conversation comments and its reviews; a GitHub
 * issue's comments; a Linear issue's comment threads (they resolve and take replies). Read when you
 * open it in the task's Activity; replies and resolving go out as you (gh, your Linear connection).
 */

export interface LinkComment {
  id: string;
  /** Who wrote it (a login, a display name). */
  by: string;
  /** Written by a bot or an app (CI, review bots, integrations). */
  bot: boolean;
  at: string;
  /** Markdown, as written. */
  text: string;
  url: string | null;
}

export interface LinkThread {
  /** Its id where it lives: a review thread's, a comment's or a review's node id; a Linear thread's first comment. */
  id: string;
  /** thread: a review thread or a Linear thread; comment: a PR's or an issue's conversation comment; review: a review's verdict and words. */
  kind: "thread" | "comment" | "review";
  /** A review thread's file and line, and whether the code it was on has changed since. */
  path?: string | null;
  line?: number | null;
  outdated?: boolean;
  /** null: it does not resolve. */
  resolved: boolean | null;
  canResolve: boolean;
  canReply: boolean;
  /** A review's verdict: APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED. */
  state?: string | null;
  /** Oldest first: the first one opens it. */
  comments: LinkComment[];
  /** Opened by a bot. */
  bot: boolean;
  /** Its latest comment. */
  at: string;
}

export interface Conversation {
  threads: LinkThread[];
  /** Where a new comment goes: the PR's or issue's node id (GitHub), the issue's id (Linear). */
  subject: string | null;
}

type Actor = { login?: string; __typename?: string } | null;
type Node = { id: string; author?: Actor; body?: string; createdAt?: string; url?: string };
type Review = Node & { state?: string; submittedAt?: string };
type ReviewThread = { id: string; isResolved?: boolean; isOutdated?: boolean; path?: string; line?: number | null; originalLine?: number | null; viewerCanResolve?: boolean; viewerCanUnresolve?: boolean; viewerCanReply?: boolean; comments?: { nodes?: Node[] } };

const FIELDS = "id author{login __typename} body createdAt url";

/** One GraphQL query for a pull request's conversation (the last 100 of each). */
export const PR_QUERY = `query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){id comments(last:100){nodes{${FIELDS}}} reviews(last:100){nodes{${FIELDS} state submittedAt}} reviewThreads(last:100){nodes{id isResolved isOutdated path line originalLine viewerCanResolve viewerCanUnresolve viewerCanReply comments(first:100){nodes{${FIELDS}}}}}}}}`;
/** An issue's comments. */
export const ISSUE_QUERY = `query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){id comments(last:100){nodes{${FIELDS}}}}}}`;
/** Resolving and unresolving a review thread, replying to one, and a new comment on a PR or an issue. */
export const GH_RESOLVE = "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}";
export const GH_UNRESOLVE = "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}";
export const GH_REPLY = "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}";
export const GH_COMMENT = "mutation($id:ID!,$body:String!){addComment(input:{subjectId:$id,body:$body}){commentEdge{node{id}}}}";

/** A Linear issue's comments with their threads (its id is the issue's identifier, ENG-123). */
export const LINEAR_QUERY = "query($id:String!){ issue(id:$id){ id comments(first:250){ nodes{ id body createdAt url resolvedAt parent{ id } user{ displayName name } botActor{ name } externalUser{ name } } } } }";
export const LINEAR_RESOLVE = "mutation($id:String!){ commentResolve(id:$id){ success } }";
export const LINEAR_UNRESOLVE = "mutation($id:String!){ commentUnresolve(id:$id){ success } }";
export const LINEAR_REPLY = "mutation($issue:String!,$parent:String!,$body:String!){ commentCreate(input:{ issueId:$issue, parentId:$parent, body:$body }){ success } }";

/** A node id from GitHub or Linear (no quotes, spaces or braces). */
export const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_=-]{4,120}$/.test(id);
/** A reply's words: something, and not a novel. */
export const validBody = (body: unknown): body is string => typeof body === "string" && body.trim().length > 0 && body.length <= 20_000;

const who = (a: Actor | undefined) => ({ by: a?.login ?? "ghost", bot: a?.__typename === "Bot" || /\[bot\]$/.test(a?.login ?? "") });
const comment = (c: Node): LinkComment => ({ id: c.id, ...who(c.author), at: c.createdAt ?? "", text: c.body ?? "", url: c.url ?? null });
const latest = (cs: LinkComment[]) => cs.reduce((a, c) => (c.at > a ? c.at : a), "");
/** Newest activity first: what changed shows on top. */
const byActivity = (a: LinkThread, b: LinkThread) => b.at.localeCompare(a.at);

/** A pull request or an issue from GitHub's answer to PR_QUERY or ISSUE_QUERY. */
export function githubThreads(data: unknown): Conversation {
  const repo = (data as { data?: { repository?: { pullRequest?: { id?: string; comments?: { nodes?: Node[] }; reviews?: { nodes?: Review[] }; reviewThreads?: { nodes?: ReviewThread[] } }; issue?: { id?: string; comments?: { nodes?: Node[] } } } } })?.data?.repository;
  const subject = (repo?.pullRequest ?? repo?.issue) as { id?: string; comments?: { nodes?: Node[] }; reviews?: { nodes?: Review[] }; reviewThreads?: { nodes?: ReviewThread[] } } | undefined;
  if (!subject) return { threads: [], subject: null };
  const threads: LinkThread[] = [];
  for (const c of subject.comments?.nodes ?? []) {
    const cs = [comment(c)];
    threads.push({ id: c.id, kind: "comment", resolved: null, canResolve: false, canReply: true, comments: cs, bot: cs[0]!.bot, at: cs[0]!.at });
  }
  for (const r of subject.reviews?.nodes ?? []) {
    // A review that only holds inline comments (COMMENTED, no words) is its threads.
    if (!(r.body ?? "").trim() && (!r.state || r.state === "COMMENTED" || r.state === "PENDING")) continue;
    const c: LinkComment = { ...comment(r), at: r.submittedAt ?? r.createdAt ?? "" };
    threads.push({ id: r.id, kind: "review", resolved: null, canResolve: false, canReply: false, state: r.state ?? null, comments: [c], bot: c.bot, at: c.at });
  }
  for (const t of subject.reviewThreads?.nodes ?? []) {
    const cs = (t.comments?.nodes ?? []).map(comment).filter((c) => c.at);
    if (!cs.length) continue;
    const resolved = Boolean(t.isResolved);
    threads.push({
      id: t.id,
      kind: "thread",
      path: t.path ?? null,
      line: t.line ?? t.originalLine ?? null,
      outdated: Boolean(t.isOutdated),
      resolved,
      canResolve: resolved ? Boolean(t.viewerCanUnresolve) : Boolean(t.viewerCanResolve),
      canReply: Boolean(t.viewerCanReply),
      comments: cs,
      bot: cs[0]!.bot,
      at: latest(cs),
    });
  }
  return { threads: threads.filter((t) => t.at).sort(byActivity), subject: subject.id ?? null };
}

type LinearNode = { id: string; body?: string; createdAt?: string; url?: string; resolvedAt?: string | null; parent?: { id: string } | null; user?: { displayName?: string; name?: string } | null; botActor?: { name?: string } | null; externalUser?: { name?: string } | null };

/** A Linear issue's comment threads from its answer to LINEAR_QUERY: each top-level comment with its replies. */
export function linearThreads(data: unknown): Conversation {
  const d = data as { data?: { issue?: { id?: string; comments?: { nodes?: LinearNode[] } } | null } };
  const issue = d?.data?.issue;
  if (!issue) return { threads: [], subject: null };
  const nodes = (issue.comments?.nodes ?? []).filter((c) => c.createdAt);
  const asComment = (c: LinearNode): LinkComment => ({ id: c.id, by: c.user?.displayName || c.user?.name || c.botActor?.name || c.externalUser?.name || "Linear", bot: !c.user, at: c.createdAt!, text: c.body ?? "", url: c.url ?? null });
  const threads = nodes
    .filter((c) => !c.parent)
    .map((root): LinkThread => {
      const cs = [root, ...nodes.filter((c) => c.parent?.id === root.id)].map(asComment).sort((a, b) => a.at.localeCompare(b.at));
      return { id: root.id, kind: "thread", resolved: Boolean(root.resolvedAt), canResolve: true, canReply: true, comments: cs, bot: cs[0]!.bot, at: latest(cs) };
    });
  return { threads: threads.sort(byActivity), subject: issue.id ?? null };
}

/** owner, repo and number of a pull request's or an issue's page on GitHub. */
export function githubRef(url: string): { owner: string; repo: string; number: number; pr: boolean } | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[4]), pr: m[3] === "pull" } : null;
}

/** A reply to a conversation comment (GitHub has no threads there): a new comment that quotes it. */
export function quoteReply(to: Pick<LinkComment, "by" | "text">, body: string): string {
  const quoted = to.text
    .split("\n")
    .filter((l) => l.trim())
    .slice(0, 3)
    .map((l) => `> ${l}`)
    .join("\n");
  return `${quoted ? `${quoted}\n\n` : ""}@${to.by} ${body.trim()}`;
}
