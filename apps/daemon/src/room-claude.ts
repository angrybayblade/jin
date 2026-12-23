import { createRequire } from "node:module";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Room agents keep their Claude sessions in a folder of their own (`$JIN_HOME/claude`), so they
 * do not fill the list of sessions in your Claude app. The folder has your settings, CLAUDE.md,
 * skills, agents, commands and plugins (linked to yours), and your MCP servers (copied before
 * each turn). Its sign-in is its own: once, `CLAUDE_CONFIG_DIR=~/.jin/claude claude`, then
 * /login. Until then room agents use your own folder, as before, and show in the app.
 */

/** What is linked from your Claude folder, as it is (edits to it reach room agents too). */
const LINKED = ["settings.json", "CLAUDE.md", "skills", "agents", "commands", "plugins", "output-styles"];
/** A sign-in is checked again after this long (a missing one sooner: you may be signing in now). */
const RECHECK_IN_MS = 10 * 60_000;
const RECHECK_OUT_MS = 60_000;

export const roomClaudeDir = (home: string) => join(home, "claude");

/** Whether Claude Code is signed in with this folder: its own `claude auth status`, from the SDK's copy. */
export async function claudeSignedIn(configDir: string): Promise<boolean> {
  try {
    const sdk = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk");
    const bin = createRequire(sdk).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`);
    const p = Bun.spawn([bin, "auth", "status"], { env: { ...process.env, CLAUDE_CONFIG_DIR: configDir }, stdout: "pipe", stderr: "ignore" });
    const out = await Promise.race([new Response(p.stdout).text(), Bun.sleep(15_000).then(() => (p.kill(), ""))]);
    return JSON.parse(out).loggedIn === true;
  } catch {
    // No such build here, or an answer that is not JSON: as if not signed in (agents stay in your folder).
    return false;
  }
}

export class RoomClaude {
  readonly dir: string;
  private known: { in: boolean; at: number } | null = null;

  constructor(
    home: string,
    private o: { userDir?: string; userJson?: string; signedIn?: (dir: string) => Promise<boolean> } = {},
  ) {
    this.dir = roomClaudeDir(home);
  }

  /** Your own Claude folder, and the file Claude Code keeps your MCP servers in. */
  private get userDir() {
    return this.o.userDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  }
  private get userJson() {
    return this.o.userJson ?? (process.env.CLAUDE_CONFIG_DIR ? join(this.userDir, ".claude.json") : join(homedir(), ".claude.json"));
  }

  /**
   * The environment for a room agent's turn: this folder once it is signed in (made ready
   * first), else nothing (your own folder). Its session's transcript is moved to the folder it
   * runs in, so a session from before (or after a sign-out) still resumes.
   */
  async env(sessionId?: string): Promise<Record<string, string>> {
    const now = Date.now();
    if (!this.known || now - this.known.at > (this.known.in ? RECHECK_IN_MS : RECHECK_OUT_MS)) {
      this.known = { in: await (this.o.signedIn ?? claudeSignedIn)(this.dir), at: now };
    }
    const use = this.known.in;
    if (use) this.prepare();
    if (sessionId) this.moveTranscript(sessionId, use ? this.dir : this.userDir, use ? this.userDir : this.dir);
    return use ? { CLAUDE_CONFIG_DIR: this.dir } : {};
  }

  /** The folder with your settings linked in and your MCP servers as they are now. */
  prepare() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const name of LINKED) {
      const from = join(this.userDir, name);
      const to = join(this.dir, name);
      if (!existsSync(from) || exists(to)) continue;
      try {
        symlinkSync(from, to);
      } catch {
        // made at the same moment by another turn
      }
    }
    const mine = readJson(this.userJson).mcpServers ?? {};
    const file = join(this.dir, ".claude.json");
    const theirs = readJson(file);
    if (JSON.stringify(theirs.mcpServers ?? {}) === JSON.stringify(mine)) return;
    // Their settings may hold secrets (headers, env): only you can read the copy.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...theirs, mcpServers: mine }, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  /** A session's transcript (and the folder of the same name beside it), from one Claude folder to the other. */
  private moveTranscript(sessionId: string, to: string, from: string) {
    if (!/^[\w-]+$/.test(sessionId)) return;
    const src = join(from, "projects");
    let folders: string[];
    try {
      folders = readdirSync(src);
    } catch {
      return;
    }
    for (const folder of folders) {
      const file = join(src, folder, `${sessionId}.jsonl`);
      if (!existsSync(file)) continue;
      const dest = join(to, "projects", folder);
      if (existsSync(join(dest, `${sessionId}.jsonl`))) return;
      mkdirSync(dest, { recursive: true });
      for (const name of [`${sessionId}.jsonl`, sessionId]) if (existsSync(join(src, folder, name))) move(join(src, folder, name), join(dest, name));
      return;
    }
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function readJson(file: string): { mcpServers?: unknown; [k: string]: unknown } {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** A rename, or a copy then delete across file systems. */
function move(from: string, to: string) {
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}
