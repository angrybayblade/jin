import { Glob } from "bun";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_LABEL, majors, shellOut, type AgentLaunch } from "./agents";
import { taskRules } from "./claude-cli";
import type { Config } from "./config";
import type { ModelInfo } from "./models";

/**
 * pi in a terminal tab. jin's extension (`hooks/pi-extension.ts`, passed with `-e`, so it loads
 * without pi's project-trust question) checks every tool call with the daemon: what jin never
 * runs is blocked, and outward actions ask you in pi's own prompt. pi blocks a call whose
 * handler fails, so nothing runs unchecked. pi keeps its own models and sign-ins (~/.pi/agent).
 */

export const PI_EXTENSION = join(import.meta.dir, "hooks", "pi-extension.ts");

/** pi's agent folder: its settings, sign-ins and sessions. */
export const piAgentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/** pi names each session file `<timestamp>_<id>.jsonl`, under sessions/<its folder>/. */
export function piHasSession(sessionId: string, agentDir = piAgentDir()): boolean {
  if (!/^[\w-]+$/.test(sessionId)) return false;
  const dir = process.env.PI_CODING_AGENT_SESSION_DIR ?? join(agentDir, "sessions");
  if (!existsSync(dir)) return false;
  for (const _ of new Glob(`**/*_${sessionId}.jsonl`).scanSync({ cwd: dir, onlyFiles: true })) return true;
  return false;
}

/** `pi --list-models`: a table of the models its sign-ins give (a sentence, so none, when there are none). */
export function readPiModels(out: string): ModelInfo[] {
  const rows = out.split("\n").map((l) => l.trim().split(/\s{2,}/));
  const head = rows.findIndex((r) => r[0] === "provider" && r[1] === "model");
  if (head < 0) return [];
  const thinking = rows[head]!.indexOf("thinking");
  return rows.slice(head + 1).filter((r) => r.length > 1).map(([provider, model, ...rest]) => ({ id: `${provider}/${model}`, label: `${model} (${provider})`, ...(thinking > 1 && rest[thinking - 2] === "no" ? { efforts: [] } : {}) }));
}

export function piLaunch(config: Config, binDir?: string): AgentLaunch {
  const launch: AgentLaunch = {
    id: "pi",
    label: AGENT_LABEL.pi,
    models: async () => {
      const r = await shellOut('"$1" --list-models </dev/null', "pi", 15_000);
      if (!r || r.code !== 0) throw new Error("`pi --list-models` did not answer");
      return readPiModels(r.out);
    },
    bin: "pi",
    canFork: false,
    // jin's extension uses pi's extension API as of 1.x; another major may load it differently.
    supports: majors("pi", [1], "Its extension API may have changed, so jin could not be sure it checks pi's tool calls."),
    argv: (ctx) => {
      const args = ["pi", "-e", PI_EXTENSION];
      if (ctx.taskId) {
        const rules = taskRules({ ...ctx, taskId: ctx.taskId, journal: Boolean(binDir && ctx.terminalId), links: launch.linksOf?.(ctx.taskId) ?? [], preContext: launch.preContextOf?.(ctx.taskId), brief: launch.briefOf?.(ctx.taskId) });
        args.push("--append-system-prompt", rules);
      }
      if (ctx.resume) args.push("--session", ctx.resume);
      else if (ctx.prompt?.trim()) args.push(ctx.prompt.trim());
      return args;
    },
    env: (_w, ctx) => ({
      JIN_HOME: config.home,
      ...(binDir ? { PATH: `${binDir}:${process.env.PATH ?? ""}` } : {}),
      // jin's journal and task-context tools, through `jin-task mcp` (it knows its terminal).
      ...(ctx?.taskId && ctx.terminalId && binDir
        ? { JIN_PI_MCP: JSON.stringify({ command: join(binDir, "jin-task"), args: ["mcp"], env: { JIN_TERMINAL_ID: ctx.terminalId, JIN_HOME: config.home }, exposure: "direct" }) }
        : {}),
    }),
    hasSession: (id) => piHasSession(id),
  };
  return launch;
}
