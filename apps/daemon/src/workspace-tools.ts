/**
 * jin's own tools reach every agent (chats, room agents, terminal tabs, on every harness) as
 * one MCP server named "workspace": the agent sees mcp__workspace__list_tasks,
 * mcp__workspace__journal and so on. The name says what they act on (the user's workspace: its
 * tasks, docs, chats, journal and memory), which an agent that has never heard of jin can read.
 *
 * FYI: "workspace" is a common name, and a user's own MCP server may have it too (a Google
 * Workspace server, say). So the policy allows without asking only the names listed here; any
 * other tool under mcp__workspace__ is gated like any MCP tool (outward-sounding ones ask).
 * A new tool must be added here, or its calls get the generic MCP rules (a test checks this).
 */
export const WORKSPACE_MCP = "workspace";

/** The MCP name an agent sees for one of jin's tools. */
export const workspaceToolId = (name: string) => `mcp__${WORKSPACE_MCP}__${name}`;

/** Every tool jin serves on its "workspace" server, in any session. */
export const WORKSPACE_TOOLS: ReadonlySet<string> = new Set([
  // jin's chat and the desk (chats.ts)
  "list_machines",
  "catch_up",
  "task_context",
  "list_chats",
  "read_chat",
  "refresh_github",
  "list_repos",
  "list_tasks",
  "link_task",
  "review_prs",
  "start_task",
  "start_agent",
  "memory_search",
  "task_memory",
  "keep_memory",
  "archive_task",
  "remove_task",
  "list_hooks",
  "save_hook",
  "delete_hook",
  "update_feed",
  // docs (docs.ts), in chats and rooms
  "list_docs",
  "read_doc",
  "create_doc",
  "suggest_doc_edit",
  "comment_doc",
  // room agents (rooms.ts, main.ts) and terminal tabs (hooks/jin-task.ts)
  "room_threads",
  "room_unread",
  "room_recent",
  "room_search",
  "room_post",
  "journal",
  "task_journal",
  "branch_from",
  "attach_pr",
  "task_prs",
]);
