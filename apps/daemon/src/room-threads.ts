import type { Database } from "bun:sqlite";
import { now } from "./db";
import { HttpError } from "./http";

/**
 * A room's threads, its members from the terminal tabs, and who has read what.
 *
 * - Threads are numbered per task: #1 is General (the room's conversation as it always was); you
 *   open the others, each with a title, a description and rules (what may and may not be
 *   discussed in it), and close them, with a conclusion when there is one.
 * - Readers: you ("you"), each room agent (its id) and each terminal tab you added ("tab:<id>").
 *   A message is read by a reader once handed to it; its own messages count as read. A message's
 *   author is written the same way as its reader, so "not mine and not read" is one query.
 * - Agents never wake each other: reading and posting here is all a tab does, when you ask it.
 */

export interface RoomThread {
  taskId: string;
  no: number;
  title: string;
  description: string;
  /** What may and may not be discussed in it (shown first whenever an agent reads it). */
  rules: string;
  closedAt: string | null;
  conclusion: string | null;
  createdAt: string;
}

export interface ThreadView extends RoomThread {
  /** Messages in it (not the room's own notes). */
  posts: number;
  /** Unread for the reader asked about. */
  unread: number;
  lastAt: string | null;
}

/** A terminal tab taking part in the room: it reads and posts through jin's tools, only when you ask it. */
export interface RoomMember {
  taskId: string;
  terminalId: string;
  handle: string;
  name: string;
  /** The agent the tab runs (claude, codex, pi, opencode). */
  agent: string | null;
  addedAt: string;
}

/** A message as a reader is handed it. */
export interface ThreadPost {
  seq: number;
  thread: number;
  author: string;
  authorName: string;
  authorHandle: string | null;
  text: string;
  at: string;
}

export const GENERAL = 1;
/** How many unread messages one read hands over; the rest wait for the next. */
export const UNREAD_BATCH = 30;
export const tabReader = (terminalId: string) => `tab:${terminalId}`;

const toThread = (r: any): RoomThread => ({ taskId: r.task_id, no: r.no, title: r.title, description: r.description, rules: r.rules, closedAt: r.closed_at ?? null, conclusion: r.conclusion ?? null, createdAt: r.created_at });
const toMember = (r: any): RoomMember => ({ taskId: r.task_id, terminalId: r.terminal_id, handle: r.handle, name: r.name, agent: r.agent ?? null, addedAt: r.added_at });
const toPost = (r: any): ThreadPost => ({ seq: r.seq, thread: r.thread, author: r.author, authorName: r.author_name, authorHandle: r.author_handle ?? null, text: r.text, at: r.at });

export class RoomThreads {
  constructor(private db: Database) {}

  /** A room has General from the start. */
  ensureGeneral(taskId: string, at = now()) {
    this.db.query("insert or ignore into room_threads (task_id, no, title, created_at) values (?, ?, 'General', ?)").run(taskId, GENERAL, at);
  }

  get(taskId: string, no: number): RoomThread {
    const r = this.db.query("select * from room_threads where task_id = ? and no = ?").get(taskId, no);
    if (!r) throw new HttpError(404, `no thread #${no} in this room`);
    return toThread(r);
  }

  /** Every thread, General first, then the open ones newest first, then the closed; with the reader's unread. */
  list(taskId: string, reader: string): ThreadView[] {
    const rows = this.db
      .query(
        `select t.*,
          (select count(*) from room_messages m where m.task_id = t.task_id and m.thread = t.no and m.kind = 'message') as posts,
          (select max(m.at) from room_messages m where m.task_id = t.task_id and m.thread = t.no and m.kind = 'message') as last_at,
          (select count(*) from room_messages m where m.task_id = t.task_id and m.thread = t.no and m.kind = 'message' and m.author != ?
             and not exists (select 1 from room_reads r where r.reader = ? and r.seq = m.seq)) as unread
         from room_threads t where t.task_id = ?`,
      )
      .all(reader, reader, taskId) as any[];
    const view = (r: any): ThreadView => ({ ...toThread(r), posts: r.posts, unread: r.unread, lastAt: r.last_at ?? null });
    const rank = (t: ThreadView) => (t.no === GENERAL ? 0 : t.closedAt ? 2 : 1);
    return rows.map(view).sort((a, b) => rank(a) - rank(b) || (b.lastAt ?? b.createdAt).localeCompare(a.lastAt ?? a.createdAt));
  }

  create(taskId: string, p: { title?: string; description?: string; rules?: string }): RoomThread {
    const title = (p.title ?? "").trim().slice(0, 140);
    if (!title) throw new HttpError(400, "a thread needs a title");
    this.ensureGeneral(taskId);
    const no = ((this.db.query("select coalesce(max(no), 0) as n from room_threads where task_id = ?").get(taskId) as { n: number }).n ?? 0) + 1;
    this.db.query("insert into room_threads (task_id, no, title, description, rules, created_at) values (?, ?, ?, ?, ?, ?)").run(taskId, no, title, (p.description ?? "").trim().slice(0, 4000), (p.rules ?? "").trim().slice(0, 4000), now());
    return this.get(taskId, no);
  }

  /** Change a thread's title, description or rules; says which changed (the room notes rule changes in the thread). */
  update(taskId: string, no: number, p: { title?: string; description?: string; rules?: string }): { thread: RoomThread; changed: string[] } {
    const t = this.get(taskId, no);
    const next = {
      title: p.title === undefined ? t.title : p.title.trim().slice(0, 140),
      description: p.description === undefined ? t.description : p.description.trim().slice(0, 4000),
      rules: p.rules === undefined ? t.rules : p.rules.trim().slice(0, 4000),
    };
    if (!next.title) throw new HttpError(400, "a thread needs a title");
    const changed = (["title", "description", "rules"] as const).filter((k) => next[k] !== t[k]);
    this.db.query("update room_threads set title = ?, description = ?, rules = ? where task_id = ? and no = ?").run(next.title, next.description, next.rules, taskId, no);
    return { thread: this.get(taskId, no), changed };
  }

  close(taskId: string, no: number, conclusion?: string | null): RoomThread {
    if (no === GENERAL) throw new HttpError(400, "General stays open: it is the room's conversation");
    this.get(taskId, no);
    const c = conclusion?.trim().slice(0, 8000) || null;
    this.db.query("update room_threads set closed_at = ?, conclusion = ? where task_id = ? and no = ?").run(now(), c, taskId, no);
    return this.get(taskId, no);
  }

  reopen(taskId: string, no: number): RoomThread {
    this.get(taskId, no);
    this.db.query("update room_threads set closed_at = null where task_id = ? and no = ?").run(taskId, no);
    return this.get(taskId, no);
  }

  /** Closed threads that say what they concluded (for the task's wrap-up). */
  conclusions(taskId: string): RoomThread[] {
    return this.db.query("select * from room_threads where task_id = ? and closed_at is not null and conclusion is not null order by closed_at").all(taskId).map(toThread);
  }

  // ---------------------------------------------------------------- members (terminal tabs)

  members(taskId: string): RoomMember[] {
    return this.db.query("select * from room_members where task_id = ? order by added_at").all(taskId).map(toMember);
  }

  member(taskId: string, terminalId: string): RoomMember | null {
    const r = this.db.query("select * from room_members where task_id = ? and terminal_id = ?").get(taskId, terminalId);
    return r ? toMember(r) : null;
  }

  addMember(taskId: string, m: { terminalId: string; handle: string; name: string; agent: string | null }): RoomMember {
    this.db.query("insert or replace into room_members (task_id, terminal_id, handle, name, agent, added_at) values (?, ?, ?, ?, ?, ?)").run(taskId, m.terminalId, m.handle, m.name, m.agent, now());
    return this.member(taskId, m.terminalId)!;
  }

  renameMember(taskId: string, terminalId: string, handle: string): RoomMember {
    this.db.query("update room_members set handle = ? where task_id = ? and terminal_id = ?").run(handle, taskId, terminalId);
    const m = this.member(taskId, terminalId);
    if (!m) throw new HttpError(404, "that tab is not in this room");
    return m;
  }

  removeMember(taskId: string, terminalId: string) {
    this.db.query("delete from room_members where task_id = ? and terminal_id = ?").run(taskId, terminalId);
  }

  // ---------------------------------------------------------------- reading

  isRead(reader: string, seq: number): boolean {
    return Boolean(this.db.query("select 1 from room_reads where reader = ? and seq = ?").get(reader, seq));
  }

  markRead(reader: string, seqs: number[]) {
    const ins = this.db.query("insert or ignore into room_reads (reader, seq) values (?, ?)");
    this.db.transaction(() => {
      for (const s of seqs) ins.run(reader, s);
    })();
  }

  /** Back to unread: handed over again with the reader's next turn. */
  markUnread(reader: string, seq: number) {
    this.db.query("delete from room_reads where reader = ? and seq = ?").run(reader, seq);
  }

  /** You read a thread up to a message: what the room tab marks as you look. */
  readUpTo(taskId: string, reader: string, no: number, upto: number) {
    const seqs = (this.db.query("select seq from room_messages where task_id = ? and thread = ? and kind = 'message' and seq <= ? and author != ?").all(taskId, no, upto, reader) as { seq: number }[]).map((r) => r.seq);
    this.markRead(reader, seqs);
  }

  /** The reader's unread messages (in one thread, or every thread), oldest first, at most `limit`: handed over, they are read. */
  takeUnread(taskId: string, reader: string, no?: number, limit = UNREAD_BATCH): { posts: ThreadPost[]; more: number } {
    const rows = this.db
      .query(
        `select * from room_messages m where m.task_id = ? ${no ? "and m.thread = ?" : ""} and m.kind = 'message' and m.author != ?
         and not exists (select 1 from room_reads r where r.reader = ? and r.seq = m.seq) order by m.seq`,
      )
      .all(...(no ? [taskId, no, reader, reader] : [taskId, reader, reader]))
      .map(toPost);
    const posts = rows.slice(0, limit);
    this.markRead(
      reader,
      posts.map((p) => p.seq),
    );
    return { posts, more: rows.length - posts.length };
  }

  /** The last n messages of a thread, the reader's own included, oldest first. */
  recent(taskId: string, no: number, n = 20): ThreadPost[] {
    return this.db
      .query("select * from (select * from room_messages where task_id = ? and thread = ? and kind = 'message' order by seq desc limit ?) order by seq")
      .all(taskId, no, Math.max(1, Math.min(n, 100)))
      .map(toPost);
  }

  /**
   * Messages that match, newest first, in one thread or the whole room. Words by default (every
   * word, in any order: what is typed is never query syntax); a regular expression when asked.
   */
  search(taskId: string, query: string, opts: { regex?: boolean; no?: number; limit?: number } = {}): ThreadPost[] {
    const limit = Math.max(1, Math.min(opts.limit ?? 30, 100));
    const thread = opts.no ? "and m.thread = ?" : "";
    if (opts.regex) {
      let re: RegExp;
      try {
        re = new RegExp(query, "i");
      } catch (err) {
        throw new HttpError(400, `not a regular expression: ${err instanceof Error ? err.message : String(err)}`);
      }
      const all = this.db.query(`select * from room_messages m where m.task_id = ? ${thread} and m.kind = 'message' order by m.seq desc`).all(...(opts.no ? [taskId, opts.no] : [taskId])).map(toPost);
      return all.filter((p) => re.test(p.text)).slice(0, limit);
    }
    const words = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
    if (!words.length) return [];
    const match = words.map((w) => `"${w}"`).join(" ");
    return this.db
      .query(`select m.* from room_fts join room_messages m on m.seq = room_fts.rowid where room_fts match ? and m.task_id = ? ${thread} and m.kind = 'message' order by m.seq desc limit ?`)
      .all(...(opts.no ? [match, taskId, opts.no, limit] : [match, taskId, limit]))
      .map(toPost);
  }

  /** A task's room is gone with it. */
  removeTask(taskId: string) {
    this.db.query("delete from room_reads where seq in (select seq from room_messages where task_id = ?)").run(taskId);
    this.db.query("delete from room_threads where task_id = ?").run(taskId);
    this.db.query("delete from room_members where task_id = ?").run(taskId);
  }
}

const ago = (iso: string, at = Date.now()) => {
  const s = Math.max(0, (at - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};
const who = (p: ThreadPost) => (p.author === "you" ? "the user" : p.authorHandle ? `@${p.authorHandle}` : p.authorName);

/** A thread's head as agents read it: its number and title, open or closed, its description and its rules. */
export function threadHead(t: RoomThread): string {
  return [
    `#${t.no} ${t.title}${t.closedAt ? " (closed: no new posts)" : ""}`,
    t.description ? `About: ${t.description}` : "",
    t.rules ? `Rules (what may and may not be discussed here; keep to them): ${t.rules}` : "",
    t.closedAt && t.conclusion ? `Conclusion: ${t.conclusion}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Posts as agents read them, grouped under their threads' heads (rules first). */
export function renderPosts(threads: (no: number) => RoomThread, posts: ThreadPost[], me?: string): string {
  const out: string[] = [];
  let at = 0;
  for (const p of posts) {
    if (p.thread !== at) {
      at = p.thread;
      out.push(`\n${threadHead(threads(p.thread))}`);
    }
    out.push(`— ${p.author === me ? "you" : who(p)} (${ago(p.at)}, message ${p.seq}): ${p.text}`);
  }
  return out.join("\n").trim();
}
