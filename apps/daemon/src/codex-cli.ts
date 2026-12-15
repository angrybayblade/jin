import { Glob } from "bun";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_LABEL, type AgentLaunch, type LaunchContext } from "./agents";
import { CodexAppServer } from "./codex-app-server";
import { taskRules } from "./claude-cli";
import type { Config } from "./config";
import { HttpError } from "./http";
import { knownEfforts, type ModelInfo } from "./models";

/**
 * Codex in a terminal tab. jin passes everything per launch with -c, so nothing is written
 * into the repos or into ~/.codex except one thing: Codex runs a hook only once it is trusted,
 * and skips an untrusted one without a word, so before each start jin checks its hooks through
 * Codex's app-server and trusts them (a `hooks.state` entry in ~/.codex/config.toml). If they
 * are still not trusted, the tab does not start.
 *
 * Codex runs in its workspace-write sandbox with the network off: anything outward (a push,
 * a pull request, a message) needs the network, so Codex asks the user in the terminal first.
 */

const HOOK = join(import.meta.dir, "hooks", "codex-hook.ts");
const TOOL_EVENTS = ["PreToolUse", "PostToolUse", "PermissionRequest"] as const;
const OTHER_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;

/** A TOML string (JSON's escapes are valid TOML basic-string escapes). */
export const toml = (s: string) => JSON.stringify(s);

/** jin's hooks, as -c flags: the same text on every launch, so Codex's trust in them holds. */
export function codexHookFlags(execPath = process.execPath, hook = HOOK): string[] {
  const command = (e: string) => `${JSON.stringify(execPath)} ${JSON.stringify(hook)} ${e}`;
  return [
    ...TOOL_EVENTS.map((e) => `hooks.${e}=[{matcher="*", hooks=[{type="command", command=${toml(command(e))}, timeout=${e === "PreToolUse" ? 30 : 10}}]}]`),
    ...OTHER_EVENTS.map((e) => `hooks.${e}=[{hooks=[{type="command", command=${toml(command(e))}, timeout=10}]}]`),
  ].flatMap((f) => ["-c", f]);
}

/** The sandbox jin runs Codex in, whatever ~/.codex/config.toml says: workspace writes, no network, ask first. */
export const CODEX_SANDBOX = ["-s", "workspace-write", "-a", "on-request", "-c", "sandbox_workspace_write.network_access=false"];

const SANDBOX_RULE =
  "SANDBOX: you run in Codex's workspace-write sandbox with the network off. Anything that needs the network (git push, gh, fetching or installing packages) or talks to jin on this machine (jin-task) fails inside it: request escalated permissions for that command, and the user approves it in this terminal.";

interface HookEntry {
  key: string;
  source: string;
  trustStatus: string;
  currentHash: string;
}

/**
 * Make sure Codex will run jin's hooks: list them as Codex sees them with these flags, trust
 * the ones that are not (yet, or since they changed), and check again. Throws if any is still
 * untrusted, because Codex would then run every tool call unchecked.
 */
export async function trustCodexHooks(flags: string[], cwd: string, env: Record<string, string> = {}): Promise<void> {
  const ours = (r: { data?: { hooks?: HookEntry[] }[] }) => (r.data ?? []).flatMap((d) => d.hooks ?? []).filter((h) => h.source === "sessionFlags");
  const server = new CodexAppServer(flags, env);
  const timer = setTimeout(() => server.close(), 30_000);
  try {
    await server.initialize();
    const before = ours(await server.request("hooks/list", { cwds: [cwd] }));
    if (!before.length) throw new Error("Codex did not load jin's hooks");
    const edits = before
      .filter((h) => h.trustStatus !== "trusted" && h.trustStatus !== "managed")
      .map((h) => ({ keyPath: `hooks.state.${JSON.stringify(h.key)}.trusted_hash`, mergeStrategy: "replace", value: h.currentHash }));
    if (edits.length) await server.request("config/batchWrite", { edits });
    const after = ours(await server.request("hooks/list", { cwds: [cwd] }));
    const untrusted = after.filter((h) => h.trustStatus !== "trusted" && h.trustStatus !== "managed");
    if (untrusted.length || after.length !== before.length) throw new Error(`Codex still does not trust ${untrusted.length || "all"} of jin's hooks`);
  } finally {
    clearTimeout(timer);
    server.close();
    await server.closed.catch(() => {});
  }
}

/** Codex keeps each conversation as a rollout file named after its id, under sessions/<date>/. */
export function codexHasSession(sessionId: string, codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex")): boolean {
  if (!/^[\w-]+$/.test(sessionId)) return false;
  const dir = join(codexHome, "sessions");
  if (!existsSync(dir)) return false;
  for (const _ of new Glob(`**/*${sessionId}.jsonl`).scanSync({ cwd: dir, onlyFiles: true })) return true;
  return false;
}

/** Codex's models for this machine's sign-in (`model/list`), in its own order. */
export async function codexModels(): Promise<ModelInfo[]> {
  const server = new CodexAppServer([]);
  const timer = setTimeout(() => server.close(), 15_000);
  try {
    await server.initialize();
    const out: ModelInfo[] = [];
    let cursor: string | null = null;
    do {
      const page: { data?: CodexModel[]; nextCursor?: string | null } = await server.request("model/list", { cursor });
      for (const m of page.data ?? []) if (!m.hidden) out.push({ id: m.model, label: m.displayName || m.model, efforts: knownEfforts((m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort)), ...(m.serviceTiers?.some((t) => t.id === CODEX_FAST) ? { fast: true } : {}) });
      cursor = page.nextCursor ?? null;
    } while (cursor);
    return out;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/** Codex's service tier for its fast mode. */
export const CODEX_FAST = "priority";

interface CodexModel {
  model: string;
  displayName?: string;
  hidden?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  serviceTiers?: { id: string }[];
}

export function codexLaunch(config: Config, binDir?: string, trust: typeof trustCodexHooks = trustCodexHooks): AgentLaunch {
  const hooks = codexHookFlags();
  const launch: AgentLaunch = {
    id: "codex",
    label: AGENT_LABEL.codex,
    models: codexModels,
    bin: "codex",
    canFork: false,
    argv: (ctx) => {
      const flags = [...hooks, ...CODEX_SANDBOX];
      // jin's tools (the work journal, the task's context) through `jin-task mcp`, which knows its
      // terminal; Codex runs them without asking (they only read the task and write its journal).
      if (ctx.taskId && ctx.terminalId && binDir) {
        flags.push(
          "-c", `mcp_servers.workspace.command=${toml(join(binDir, "jin-task"))}`,
          "-c", 'mcp_servers.workspace.args=["mcp"]',
          "-c", `mcp_servers.workspace.env={JIN_TERMINAL_ID=${toml(ctx.terminalId)}, JIN_HOME=${toml(config.home)}}`,
          "-c", 'mcp_servers.workspace.default_tools_approval_mode="approve"',
        );
      }
      if (ctx.taskId) {
        const rules = taskRules({ ...ctx, taskId: ctx.taskId, journal: Boolean(binDir && ctx.terminalId), links: launch.linksOf?.(ctx.taskId) ?? [], preContext: launch.preContextOf?.(ctx.taskId), brief: launch.briefOf?.(ctx.taskId) });
        flags.push("-c", `developer_instructions=${toml(`${rules}\n${SANDBOX_RULE}`)}`);
      }
      if (ctx.resume) return ["codex", ...flags, "resume", ctx.resume];
      return ["codex", ...flags, ...(ctx.prompt?.trim() ? [ctx.prompt.trim()] : [])];
    },
    env: () => ({ JIN_HOME: config.home, ...(binDir ? { PATH: `${binDir}:${process.env.PATH ?? ""}` } : {}) }),
    hasSession: (id) => codexHasSession(id),
    prepare: async (ctx: LaunchContext) => {
      const cwd = ctx.taskRoot ?? ctx.workspaceRoot ?? homedir();
      try {
        await trust(hooks, cwd, launch.env(ctx.workspace));
      } catch (err) {
        throw new HttpError(409, `Codex did not start: jin could not get Codex to trust its hooks, and without them nothing would check its tool calls (${err instanceof Error ? err.message : err})`);
      }
    },
  };
  return launch;
}

