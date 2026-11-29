"use client";
import { Empty, Loading } from "@/components/States";
import { Markdown } from "@/components/Markdown";
import { Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleAlert, CircleDot, ExternalLink, FileText, GitPullRequest, Hash, Link2, LoaderCircle, MessageSquare, NotebookPen, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { addTaskLink, getActivity, linkConversation, removeTaskLink, replyLinkThread, resolveLinkThread } from "@/lib/actions";
import type { FeedItem, LinkConversation, LinkThread, TaskActivity, TaskLink } from "@/lib/daemon";
import { groupFeed } from "@/lib/feed-groups";
import { Row, URGENT } from "../TodayPanel";

const ICON: Record<TaskLink["kind"], typeof Hash> = { github: GitPullRequest, "slack-thread": MessageSquare, "slack-channel": Hash, notion: FileText, doc: NotebookPen, issue: CircleDot };

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};
/** jin reads the conversation on a PR and on a GitHub or Linear issue (Slack and Notion: their events only, for now). */
const readable = (l: TaskLink) => l.kind === "github" || (l.kind === "issue" && /^(linear|github):/.test(l.key));
const VERDICT: Record<string, string> = { APPROVED: "approved", CHANGES_REQUESTED: "asked for changes", DISMISSED: "review dismissed", COMMENTED: "reviewed" };
/** A comment's first words, without its markdown: the line a closed thread shows. */
const preview = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/^\s*(#+|>+|[-*+]\s)\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
const fileOf = (path: string) => path.split("/").pop() ?? path;

type Loaded = { state: "loading" } | { state: "error"; error: string } | { state: "done"; conversation: LinkConversation | null };
type Act = { reply: (t: LinkThread, body: string) => Promise<string | null>; resolve: (t: LinkThread) => Promise<string | null> };

/** One thread, closed to a line and its first words; open, all of it, with Reply and Resolve. */
function Thread({ t, open, onToggle, act }: { t: LinkThread; open: boolean; onToggle: () => void; act: Act }) {
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"reply" | "resolve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const first = t.comments[0]!;
  const replies = t.comments.length - 1;
  const review = t.kind === "review";
  const send = async () => {
    setBusy("reply");
    setError(null);
    const e = await act.reply(t, text);
    setBusy(null);
    if (e) return setError(e);
    setText("");
    setReplying(false);
  };
  const resolve = async () => {
    setBusy("resolve");
    setError(null);
    const e = await act.resolve(t);
    setBusy(null);
    if (e) setError(e);
  };
  const Mark = review ? (t.state === "APPROVED" ? Check : t.state === "CHANGES_REQUESTED" ? CircleAlert : MessageSquare) : null;
  return (
    <li className={`th${open ? " is-open" : ""}${t.resolved ? " is-resolved" : ""}${t.bot ? " is-bot" : ""}${review ? ` is-review is-${(t.state ?? "").toLowerCase()}` : ""}`}>
      <button type="button" className="th-head" onClick={onToggle} aria-expanded={open}>
        <ChevronRight size={12} className="th-chev" aria-hidden />
        {Mark && <Mark size={12} className="th-mark" aria-hidden />}
        <span className="th-by">{first.by}</span>
        {review && <span className="th-what">{VERDICT[t.state ?? ""] ?? "reviewed"}</span>}
        {t.path && (
          <span className="th-file" title={`${t.path}${t.line ? `:${t.line}` : ""}`}>
            {fileOf(t.path)}
            {t.line ? `:${t.line}` : ""}
          </span>
        )}
        {t.outdated && <span className="th-tag">outdated</span>}
        {t.resolved && <span className="th-tag is-resolved">resolved</span>}
        <span className="th-gap" />
        {replies > 0 && (
          <span className="th-replies" title={`${replies} repl${replies === 1 ? "y" : "ies"}`}>
            <MessageSquare size={11} /> {replies}
          </span>
        )}
        <span className="th-age">{ago(t.at)}</span>
      </button>
      {!open && first.text.trim() && (
        <button type="button" className="th-preview" onClick={onToggle} tabIndex={-1}>
          {preview(first.text)}
        </button>
      )}
      {open && (
        <div className="th-body">
          {t.comments.map((c, i) => (
            <div key={c.id} className={`th-comment${i > 0 ? " is-reply" : ""}`}>
              {i > 0 && (
                <div className="th-meta">
                  <span className="th-by">{c.by}</span>
                  <span className="th-age">{ago(c.at)}</span>
                </div>
              )}
              {c.text.trim() ? <Markdown content={c.text} /> : <p className="th-empty">No words, only the verdict.</p>}
            </div>
          ))}
          {replying ? (
            <form
              className="th-reply"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
                  if (e.key === "Escape") setReplying(false);
                }}
                rows={3}
                autoFocus
                placeholder={t.kind === "comment" ? `Reply to ${first.by} (a new comment that quotes theirs)` : `Reply to ${first.by}`}
                aria-label="Your reply"
              />
              <div className="th-actions">
                <span className="th-hint">⌘↵ to send · posts as you</span>
                <button type="button" className="button quiet small" onClick={() => setReplying(false)} disabled={busy !== null}>
                  Cancel
                </button>
                <button type="submit" className="button small primary" disabled={busy !== null || !text.trim()}>
                  {busy === "reply" ? <LoaderCircle size={12} className="spin" /> : null} Reply
                </button>
              </div>
            </form>
          ) : (
            (t.canReply || t.canResolve || first.url) && (
              <div className="th-actions">
                {t.canReply && (
                  <button type="button" className="button quiet small" onClick={() => setReplying(true)}>
                    {t.kind === "comment" ? "Quote reply" : "Reply"}
                  </button>
                )}
                {t.canResolve && (
                  <button type="button" className="button quiet small" onClick={() => void resolve()} disabled={busy !== null}>
                    {busy === "resolve" ? <LoaderCircle size={12} className="spin" /> : null} {t.resolved ? "Unresolve" : "Resolve"}
                  </button>
                )}
                <span className="th-gap" />
                {first.url && (
                  <a className="th-link" href={first.url} target="_blank" rel="noreferrer">
                    Open <ExternalLink size={10} />
                  </a>
                )}
              </div>
            )
          )}
          {error && <p className="machine-error th-error">{error}</p>}
        </div>
      )}
    </li>
  );
}

/** A link's threads: the open ones by people, newest activity first; resolved and bots' on asking. */
function Threads({ loaded, onReload, act }: { loaded: Loaded | undefined; onReload: () => void; act: Act }) {
  const [resolved, setResolved] = useState(false);
  const [bots, setBots] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (!loaded || loaded.state === "loading")
    return (
      <p className="th-note">
        <LoaderCircle size={12} className="spin" /> Reading the conversation…
      </p>
    );
  if (loaded.state === "error")
    return (
      <p className="machine-error th-note">
        Could not read the conversation: {loaded.error}{" "}
        <button type="button" className="button quiet small" onClick={onReload}>
          Try again
        </button>
      </p>
    );
  const all = loaded.conversation?.threads ?? null;
  if (!all) return null;
  const nResolved = all.filter((t) => t.resolved).length;
  const nBots = all.filter((t) => t.bot && !t.resolved).length;
  const shown = all.filter((t) => (resolved || !t.resolved) && (bots || !t.bot));
  const allOpen = shown.length > 0 && shown.every((t) => open.has(t.id));
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div className="th-wrap">
      <div className="th-bar">
        <span className="th-count">{all.length - nResolved} open</span>
        <span className="th-gap" />
        {nResolved > 0 && (
          <button type="button" className={`th-chip${resolved ? " is-on" : ""}`} onClick={() => setResolved(!resolved)} aria-pressed={resolved}>
            Resolved {nResolved}
          </button>
        )}
        {nBots > 0 && (
          <button type="button" className={`th-chip${bots ? " is-on" : ""}`} onClick={() => setBots(!bots)} aria-pressed={bots}>
            Bots {nBots}
          </button>
        )}
        {shown.length > 1 && (
          <button type="button" className="th-icon" onClick={() => setOpen(allOpen ? new Set() : new Set(shown.map((t) => t.id)))} title={allOpen ? "Close every thread" : "Open every thread"} aria-label={allOpen ? "Close every thread" : "Open every thread"}>
            {allOpen ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
          </button>
        )}
        <button type="button" className="th-icon" onClick={onReload} title="Read the conversation again" aria-label="Read the conversation again">
          <RefreshCw size={11} />
        </button>
      </div>
      {shown.length ? (
        <ul className="th-list">
          {shown.map((t) => (
            <Thread key={t.id} t={t} open={open.has(t.id)} onToggle={() => toggle(t.id)} act={act} />
          ))}
        </ul>
      ) : (
        <p className="th-note">{all.length ? "Nothing open from people." : "No comments yet."}</p>
      )}
    </div>
  );
}

/** One thing the task follows: a line with its latest activity; opened, its threads (PRs and issues) and its events. */
function Followed({ l, items, loaded, onOpen, onReload, onUnlink, act }: { l: TaskLink; items: FeedItem[]; loaded: Loaded | undefined; onOpen: () => void; onReload: () => void; onUnlink: () => void; act: Act }) {
  const [events, setEvents] = useState(false);
  const Icon = ICON[l.kind] ?? Link2;
  const label = l.kind === "slack-channel" ? `${l.label} · threads from ${new Date(l.since ?? l.addedAt).toLocaleDateString()}` : l.label;
  const rows = groupFeed(items)
    .flatMap((g) => g.rows)
    .sort((a, b) => b.at.localeCompare(a.at));
  const urgent = items.find((i) => URGENT[i.kind] && i.state === "new");
  const latest = items[0]?.receivedAt ?? null;
  const conversation = readable(l);
  return (
    <li className="act-item">
      <details onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && onOpen()}>
        <summary className="act-head" title={`${l.key}${l.how === "manual" ? "" : l.how === "pr" ? " · a PR of this task" : " · this task's issue"}`}>
          <ChevronRight size={13} className="fg-chevron" aria-hidden />
          <Icon size={13} className="act-icon" />
          <span className="act-title">{label}</span>
          {urgent && <span className={`fg-dot is-${urgent.kind}`} title={URGENT[urgent.kind]} />}
          {latest && <span className="fg-age">{ago(latest)}</span>}
          {l.how === "manual" && (
            <button
              type="button"
              className="act-unlink"
              onClick={(e) => {
                e.preventDefault();
                onUnlink();
              }}
              aria-label={`Unlink ${l.label}`}
              title="Unlink"
            >
              <X size={11} />
            </button>
          )}
        </summary>
        <div className="act-body">
          {conversation && <Threads loaded={loaded} onReload={onReload} act={act} />}
          {rows.length > 0 && (
            <div className="act-events">
              <button type="button" className="act-events-toggle" onClick={() => setEvents(!events)} aria-expanded={events || !conversation}>
                <ChevronRight size={11} className={`th-chev${events || !conversation ? " is-open" : ""}`} aria-hidden /> {rows.length} event{rows.length === 1 ? "" : "s"}
              </button>
              {(events || !conversation) && (
                <ul className="fg-rows">
                  {rows.map((r) => (
                    <Row key={r.id} r={r} />
                  ))}
                </ul>
              )}
            </div>
          )}
          {!conversation && rows.length === 0 && <p className="th-note">Nothing yet. Events here show as they come in.</p>}
          {l.url && (
            <a className="act-open" href={l.url} {...(l.url.startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })}>
              Open {l.kind === "github" ? "on GitHub" : l.key.startsWith("linear:") ? "in Linear" : ""} <ExternalLink size={10} />
            </a>
          )}
        </div>
      </details>
    </li>
  );
}

/**
 * What the task follows, one line each: its issue and PRs (linked by themselves), and Slack threads
 * and channels, Notion pages and docs you link. Open one for its threads (a PR's review threads,
 * comments and reviews; an issue's comments), to read, resolve and reply to, and what happened there.
 */
export function ActivityPanel({ taskId }: { taskId: string }) {
  const [a, setA] = useState<TaskActivity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const load = useCallback(() => {
    void getActivity(taskId).then((r) => ("error" in r ? setError(r.error) : (setA(r), setError(null))));
  }, [taskId]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 20_000);
    return () => clearInterval(t);
  }, [load]);
  /** Read a link's conversation: the first time it is opened, or again (`quiet`: keep what shows until it comes). */
  const read = (l: TaskLink, again = false, quiet = false) => {
    if (!readable(l) || (!again && loaded[l.key] && loaded[l.key]!.state !== "error")) return Promise.resolve();
    if (!quiet) setLoaded((c) => ({ ...c, [l.key]: { state: "loading" } }));
    return linkConversation(taskId, l.key).then((r) => setLoaded((c) => ({ ...c, [l.key]: "error" in r ? { state: "error", error: r.error } : { state: "done", conversation: r.conversation } })));
  };
  const actFor = (l: TaskLink): Act => ({
    reply: async (t, body) => {
      const conv = loaded[l.key]?.state === "done" ? (loaded[l.key] as { conversation: LinkConversation | null }).conversation : null;
      const first = t.comments[0]!;
      const r = await replyLinkThread(taskId, l.key, { thread: t.id, kind: t.kind === "comment" ? "comment" : "thread", body, subject: conv?.subject ?? null, to: t.kind === "comment" ? { by: first.by, text: first.text } : null });
      if ("error" in r) return r.error;
      await read(l, true, true);
      return null;
    },
    resolve: async (t) => {
      const r = await resolveLinkThread(taskId, l.key, t.id, !t.resolved);
      if ("error" in r) return r.error;
      await read(l, true, true);
      return null;
    },
  });

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    const r = await addTaskLink(taskId, url.trim());
    setBusy(false);
    if ("error" in r) return setError(r.error);
    setUrl("");
    load();
  };
  const remove = async (l: TaskLink) => {
    const r = await removeTaskLink(taskId, l.key);
    if ("error" in r) setError(r.error);
    load();
  };

  return (
    <div className="act-panel" data-scroll="y">
      <form className="act-add" onSubmit={add}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link a Slack thread or channel, a Notion page or an issue (paste its URL)" aria-label="Link to follow" />
        <button type="submit" className="button small" disabled={busy || !url.trim()}>
          Link
        </button>
      </form>
      {error && <p className="machine-error act-error">{error}</p>}
      {a === null && !error ? (
        <Loading />
      ) : a && a.links.length === 0 ? (
        <Empty>Nothing followed yet. The task&apos;s PRs and issue show here, with what you link.</Empty>
      ) : (
        a && (
          <ul className="act-list">
            {a.links.map((l) => (
              <Followed
                key={l.key}
                l={l}
                items={a.items.filter((i) => i.links?.includes(l.key))}
                loaded={loaded[l.key]}
                onOpen={() => void read(l)}
                onReload={() => void read(l, true)}
                onUnlink={() => void remove(l)}
                act={actFor(l)}
              />
            ))}
          </ul>
        )
      )}
    </div>
  );
}
