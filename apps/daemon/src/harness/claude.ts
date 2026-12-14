import { createSdkMcpServer, query, tool, type HookCallback, type McpServerStatus, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { BACKGROUND_GRACE_MS, BACKGROUND_WAIT_MS, type BackgroundTask, TurnHold } from "./hold";

/**
 * Wait (up to `ms`) until the claude.ai connectors are listed and none is still connecting;
 * without any after a few seconds, the user has none and nothing more is waited for.
 */
export async function connectorsReady(status: () => Promise<McpServerStatus[]>, ms = 15_000, none = 6_000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const list = await status().catch(() => [] as McpServerStatus[]);
    const cloud = list.filter((s) => s.name.startsWith("claude.ai "));
    if (cloud.length && cloud.every((s) => s.status !== "pending")) return;
    const waited = Date.now() - start;
    if (waited > ms || (!cloud.length && waited > none)) return;
    await Bun.sleep(250);
  }
}
import { claudeModel, effortFor } from "../models";
import type { AskQuestion, Harness, HarnessRun } from "./types";
import { WORKSPACE_MCP } from "../workspace-tools";

/**
 * Claude through the Claude Agent SDK. Policy is enforced twice:
 * - a PreToolUse hook runs on every tool call, including ones Claude Code would allow
 *   on its own, and sends it through jin's gate (deny, or wait for an approval);
 * - canUseTool covers the permission prompts Claude Code raises itself.
 * The hook blocks the call if it fails (onFailure: "block"), so a broken gate never
 * means an unchecked tool call.
 */
export class ClaudeHarness implements Harness {
  readonly id = "claude" as const;
  readonly adapter = "claude-agent-sdk";

  async run(run: HarnessRun): Promise<{ sessionId: string }> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    run.signal.addEventListener("abort", abort, { once: true });

    // Tool calls the hook already let through, so canUseTool does not ask twice.
    const cleared = new Set<string>();
    // A question for the user: it waits for their answers, which go into the call (as Claude Code's own prompt fills them in).
    const asking = async (input: Record<string, unknown>, signal: AbortSignal): Promise<{ allow: true; input: Record<string, unknown> } | { allow: false; reason: string }> => {
      const questions = (Array.isArray(input.questions) ? input.questions : []) as AskQuestion[];
      const answers = questions.length ? await run.ask!(questions, signal) : null;
      return answers ? { allow: true, input: { ...input, answers } } : { allow: false, reason: "The user did not answer. Go on with your best judgment, and say what you assumed." };
    };
    const preToolUse: HookCallback = async (input, toolUseId, { signal }) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      if (input.tool_name === "AskUserQuestion" && run.ask) {
        const a = await asking((input.tool_input ?? {}) as Record<string, unknown>, signal);
        if (!a.allow) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: a.reason } };
        if (toolUseId) cleared.add(toolUseId);
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: a.input } };
      }
      const verdict = await run.gate(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, signal);
      if (!verdict.allow) {
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: verdict.reason } };
      }
      if (toolUseId) cleared.add(toolUseId);
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
    };

    let sessionId = run.resume ?? "";
    // Jin's own tools, served in-process; their calls go through the same gate.
    const mcpServers = run.tools?.length
      ? {
          [WORKSPACE_MCP]: createSdkMcpServer({
            name: WORKSPACE_MCP,
            tools: run.tools.map((t) =>
              tool(t.name, t.description, t.input, async (args) => {
                try {
                  const result = await t.run(args as Record<string, unknown>);
                  return { content: [{ type: "text" as const, text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] };
                } catch (err) {
                  return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
                }
              }),
            ),
          }),
        }
      : undefined;
    // claude.ai connectors (Gmail, Slack, Linear, Notion...) connect in the background: a first
    // message sent at once runs without them. Desks that need them send it once they are up.
    // The SDK may start reading the prompt before query() returns: wait for the session first.
    let live: ReturnType<typeof query> | undefined;
    // Steerable: the prompt is a stream the user can add to while the turn runs (folded in at its next
    // step). It closes once every message sent has had its answer and no background work it started
    // is live (closing ends the process, and that work with it): until then the agent is woken when
    // the work settles, as Claude Code in a terminal is.
    const steerable = Boolean(run.steerable);
    const inbox: SDKUserMessage[] = [];
    const outstanding = new Set<string>();
    let closed = false;
    let wake: (() => void) | null = null;
    const close = () => {
      closed = true;
      wake?.();
    };
    const hold = new TurnHold({
      close,
      waitMs: BACKGROUND_WAIT_MS,
      graceMs: BACKGROUND_GRACE_MS,
      onWaiting: (tasks) => run.emit("background.waiting", { tasks }),
      onGiveUp: (tasks) => run.emit("background.gaveup", { tasks, minutes: Math.round(BACKGROUND_WAIT_MS / 60_000) }),
    });
    const userMessage = (text: string, priority?: "next"): SDKUserMessage => {
      const uuid = randomUUID();
      outstanding.add(uuid);
      return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: sessionId, uuid, ...(priority ? { priority } : {}) };
    };
    const prompt =
      run.needsConnectors || steerable
        ? (async function* () {
            if (run.needsConnectors) {
              while (!live) await Bun.sleep(10);
              const q = live;
              await connectorsReady(() => q.mcpServerStatus());
            }
            yield userMessage(run.prompt);
            if (!steerable) return;
            for (;;) {
              while (inbox.length) yield inbox.shift()!;
              if (closed) return;
              await new Promise<void>((r) => (wake = r));
              wake = null;
            }
          })()
        : run.prompt;
    run.steerable?.(async (text) => {
      if (closed) return false;
      inbox.push(userMessage(text, "next"));
      wake?.();
      return true;
    });
    const session = query({
      prompt,
      options: {
        cwd: run.cwd,
        ...(run.addDirs?.length ? { additionalDirectories: run.addDirs } : {}),
        ...(run.plugins?.length ? { plugins: run.plugins.map((path) => ({ type: "local" as const, path })) } : {}),
        // An added folder's CLAUDE.md is read too (the workspace's, for a chat that started elsewhere).
        env: { ...process.env, ...(run.addDirs?.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" } : {}), ...run.env } as Record<string, string>,
        resume: run.resume,
        // A model for another agent (a Codex one, when the machine's default model is Codex's): Claude Code's own default instead.
        model: claudeModel(run.model),
        effort: effortFor(claudeModel(run.model), run.effort),
        abortController: controller,
        permissionMode: "default",
        systemPrompt: run.instructions ? { type: "preset", preset: "claude_code", append: run.instructions } : { type: "preset", preset: "claude_code" },
        mcpServers,
        // User settings bring the user's MCP servers (Slack, Linear, Notion...); project
        // settings bring the workspace's CLAUDE.md and skills, as in Claude Code.
        settingSources: ["user", "project"],
        // Text deltas stream live to the chat; the complete message is still recorded at the end.
        includePartialMessages: true,
        hooks: { PreToolUse: [{ hooks: [preToolUse], onFailure: "block", timeout: 24 * 60 * 60 }] },
        canUseTool: async (tool, input, options) => {
          if (options.toolUseID && cleared.has(options.toolUseID)) return { behavior: "allow", updatedInput: input };
          if (tool === "AskUserQuestion" && run.ask) {
            const a = await asking(input, options.signal);
            return a.allow ? { behavior: "allow", updatedInput: a.input } : { behavior: "deny", message: a.reason };
          }
          const verdict = await run.gate(tool, input, options.signal);
          return verdict.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: verdict.reason };
        },
      },
    });

    live = session;
    try {
      for await (const message of session) {
        if ("session_id" in message && message.session_id) sessionId = message.session_id;
        if (message.type === "stream_event") {
          const ev = message.event;
          if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") run.stream?.("message.delta", { text: ev.delta.text });
          continue;
        }
        if (message.type === "system") {
          const m = message as { subtype: string; tasks?: { task_id: string; task_type: string; description: string; ambient?: boolean }[]; tool_use_id?: string; status?: string; summary?: string };
          // Background work (not watchers): what keeps the stream open.
          if (m.subtype === "background_tasks_changed" && steerable) hold.background((m.tasks ?? []).filter((t) => !t.ambient).map((t): BackgroundTask => ({ id: t.task_id, description: t.description, type: t.task_type })));
          // A background command's real outcome (its tool call answered at once, "running in the background").
          if (m.subtype === "task_notification" && m.tool_use_id) run.emit("task.done", { toolUseId: m.tool_use_id, status: m.status, summary: String(m.summary ?? "").slice(0, 300) });
        }
        if (message.type === "assistant") {
          hold.activity();
          for (const block of message.message.content) {
            if (block.type === "text" && block.text.trim()) run.emit("message", { text: block.text });
            if (block.type === "tool_use") run.emit("tool.started", { id: block.id, tool: block.name, input: block.input as Record<string, unknown> });
          }
        }
        if (message.type === "user" && Array.isArray(message.message.content)) {
          for (const block of message.message.content) {
            if (typeof block === "object" && block.type === "tool_result") run.emit("tool.result", { id: block.tool_use_id, isError: Boolean(block.is_error) });
          }
        }
        if (message.type === "result") {
          // Each answer settles the messages it took (a note folded in mid-turn is among them); with none left, the stream ends.
          const r = message as { user_message_uuids?: string[]; user_message_uuid?: string; queued_turn_count?: number };
          for (const u of r.user_message_uuids ?? (r.user_message_uuid ? [r.user_message_uuid] : [...outstanding])) outstanding.delete(u);
          if (message.subtype !== "success") hold.end();
          else if (!steerable) close();
          else hold.result(!outstanding.size && !(r.queued_turn_count ?? 0));
          run.emit("result", {
            subtype: message.subtype,
            costUsd: "total_cost_usd" in message ? message.total_cost_usd : undefined,
            turns: message.num_turns,
          });
          if (message.subtype !== "success") throw new Error(`Claude stopped: ${message.subtype}`);
        }
      }
    } finally {
      run.signal.removeEventListener("abort", abort);
      hold.end();
      close();
      session.close();
    }
    return { sessionId };
  }
}
