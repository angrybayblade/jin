import type { z } from "zod";

/** What the session manager answers when an agent wants to use a tool. */
export type ToolGate = (tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<{ allow: true } | { allow: false; reason: string }>;

/** A tool jin itself provides to an agent (served in-process as the `jin` MCP server). */
export interface WorkspaceTool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  run(args: Record<string, unknown>): Promise<unknown>;
}

/** A question an agent asks the user, with the choices it offers (the user may answer otherwise). */
export interface AskQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface HarnessRun {
  /** jin's id for the session (its hooks name it, to check a tool call against the session's rules). */
  jinSessionId?: string;
  prompt: string;
  cwd: string;
  /** More folders the agent may read and work in (beside cwd). */
  addDirs?: string[];
  /** Plugin folders to load (jin's skills for a task, as /jin:<name>), for harnesses that take them. */
  plugins?: string[];
  /** Extra environment for the agent process, e.g. CLAUDE_CONFIG_DIR for the workspace's profile. */
  env: Record<string, string>;
  /** The harness's own session id to continue, when resuming. */
  resume?: string;
  /** Model id; the harness default when unset. */
  model?: string;
  /** Reasoning effort; the model's default when unset. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Fast mode on or off, for a harness that has one (Codex); its own setting when unset. A model without it runs at its usual speed. */
  fast?: boolean;
  /** A one-off question, not a chat: not kept in the harness's own history (Codex). */
  ephemeral?: boolean;
  /** The JSON Schema the final answer must fit, for a harness that takes one (Codex). */
  outputSchema?: Record<string, unknown>;
  /** Appended to the agent's system prompt: what this chat is for. */
  instructions?: string;
  /** Hold the first message until the user's claude.ai connectors (Gmail, Slack...) have connected. */
  needsConnectors?: boolean;
  /** Jin's own tools for this chat (jin's chat gets orchestration tools; others none). */
  tools?: WorkspaceTool[];
  /** Every tool call goes through this gate before it runs. */
  gate: ToolGate;
  /** Record a session event (persisted and streamed by the session manager). */
  emit(kind: string, payload: Record<string, unknown>): void;
  /** Send a live-only event to open streams, not persisted (e.g. text deltas while a message is written). */
  stream?(kind: string, payload: Record<string, unknown>): void;
  /**
   * The user can add to the running turn (steer it): the harness hands over how. Its answer is false
   * when it cannot (the turn is over, or the harness has no way), and the caller makes it the next turn.
   */
  steerable?(send: (text: string) => Promise<boolean>): void;
  /**
   * The agent asks the user (AskUserQuestion): the answers by question text, or null when nobody
   * answered (the turn was stopped). Absent: its questions go through the gate like any tool.
   */
  ask?(questions: AskQuestion[], signal: AbortSignal): Promise<Record<string, string> | null>;
  signal: AbortSignal;
}

/**
 * An agent runtime (Claude through the Agent SDK; a scripted stand-in for tests).
 * Resolves with the harness's own session id, used to resume later.
 */
export interface Harness {
  readonly id: "claude" | "codex" | "pi" | "opencode";
  /** Which implementation runs it ("claude-agent-sdk", "codex-app-server", "scripted"). */
  readonly adapter: string;
  run(run: HarnessRun): Promise<{ sessionId: string }>;
}
