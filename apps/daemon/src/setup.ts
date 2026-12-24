import { problems } from "./problems";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type Detected, detectionScript, installPlan, isWorkspaceAt, provider, providers, type ProviderView, providerViews, readDetections, workspaceYaml } from "./adapters";
import { type Config, type WorkspaceConfig, workspaceFile } from "./config";
import { body, HttpError, json, type Router } from "./http";
import { TRACKER_IDS } from "./trackers";
import { AUTH_STATUS_SCRIPT, type AuthState, type AuthStatus, type AuthTool, authTools, type ToolView, defaultSpawn, describeTool, driveSignIn, installScript, lines, PATH_LINE, readAuthStatus, signInCommand, type SignIn, type Spawn, type Step } from "./machines";

/** What jin needs on this machine before it is useful, and how far along it is. */
export interface SetupView {
  workspaces: { id: string; root: string; adapter: string; /** Its tracker's id (null: none). */ tracker: string | null }[];
  /** Workspaces found on this machine that jin does not use yet (the ones their tooling points at first). */
  candidates: Detected[];
  /** The kinds of workspace jin can use, and which it can install. */
  providers: ProviderView[];
  auth: (AuthState & ToolView)[];
  /** Asking the tools who is signed in (it takes seconds). */
  checkingAuth: boolean;
  install: Step | null;
  /** A workspace, and gh and Claude Code signed in. */
  ready: boolean;
}

const LOG_LINES = 300;


// realpath: macOS folders are case-insensitive, so two spellings can be one folder.
const real = (d: string) => {
  try {
    return realpathSync(d);
  } catch {
    return resolve(d);
  }
};

const expand = (p: string) => resolve(p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

/**
 * First-run setup for this machine: find or install the workspace, and sign in to gh and
 * Claude Code. A workspace added here is live at once (no daemon restart). Sign-ins run here
 * in a terminal, open your browser, and show the code they ask for.
 */
export class LocalSetup {
  private auth = new Map<AuthTool, AuthState>();
  private signIns = new Map<AuthTool, SignIn>();
  private installStep: Step | null = null;
  private checked = false;

  constructor(
    private config: Config,
    private workspaces: WorkspaceConfig[],
    private addWorkspace: (w: WorkspaceConfig) => void,
    private spawn: Spawn = defaultSpawn,
    private home = homedir(),
    /** Stop using a workspace (it is gone from jin at once), and how many live tasks it has. */
    private dropWorkspace: (id: string) => void = () => {},
    private liveTasks: (id: string) => number = () => 0,
  ) {}

  /** Stop using a workspace: jin forgets it; its files stay where they are. Not while it has live tasks. */
  forget(id: string) {
    const w = this.workspaces.find((x) => x.id === id);
    if (!w) throw new HttpError(404, `jin uses no workspace ${id}`);
    const live = this.liveTasks(id);
    if (live) throw new HttpError(409, `${id} has ${live} task${live === 1 ? "" : "s"} still open; finish or remove ${live === 1 ? "it" : "them"} first`);
    const file = workspaceFile(this.config.home, id);
    if (file) rmSync(file);
    this.dropWorkspace(id);
  }

  /**
   * Where a workspace's tasks get their issues ("none": nowhere). Live at once; its file keeps
   * everything else as it was written (only the `tracker:` line changes, or is added).
   */
  setTracker(id: string, tracker: string) {
    const w = this.workspaces.find((x) => x.id === id);
    const file = workspaceFile(this.config.home, id);
    if (!w || !file) throw new HttpError(404, `jin uses no workspace ${id}`);
    if (!(TRACKER_IDS as readonly string[]).includes(tracker)) throw new HttpError(400, `tracker must be one of ${TRACKER_IDS.join(", ")}`);
    const text = readFileSync(file, "utf8");
    const line = `tracker: ${tracker}`;
    writeFileSync(file, /^tracker:.*$/m.test(text) ? text.replace(/^tracker:.*$/m, line) : `${text.replace(/\n*$/, "\n")}${line}\n`);
    w.tracker = tracker === "none" ? null : tracker;
  }

  /** Workspaces of every kind jin knows, found on this machine, that jin does not use yet. */
  candidates(): Detected[] {
    // A home other than the user's (tests): only that home's tools, not the user's PATH.
    const path = this.home === homedir() ? process.env.PATH : `${join(this.home, ".local", "bin")}:/usr/bin:/bin`;
    const r = spawnSync("sh", ["-c", `${PATH_LINE}\n${detectionScript()}`], { env: { ...process.env, HOME: this.home, PATH: path }, encoding: "utf8" });
    const seen = new Set(this.workspaces.map((w) => real(w.root)));
    return readDetections(r.stdout ?? "").found.filter((d) => {
      if (seen.has(real(d.root))) return false;
      seen.add(real(d.root));
      return true;
    });
  }

  private authOf(tool: AuthTool): AuthState {
    return this.auth.get(tool) ?? { tool, state: "unknown", account: null, url: null, code: null, needsCode: false, error: null };
  }

  private setAuth(tool: AuthTool, patch: Partial<AuthState>) {
    this.auth.set(tool, { ...this.authOf(tool), ...patch });
  }

  async view(): Promise<SetupView> {
    if (!this.checked) await this.checkAuth().catch(problems.catch("checking sign-ins"));
    const auth = authTools().map((t) => ({ ...this.authOf(t), ...describeTool(t) }));
    const signedIn = (t: AuthTool) => auth.find((a) => a.tool === t)?.state === "signed-in";
    return {
      workspaces: this.workspaces.map((w) => ({ id: w.id, root: w.root, adapter: w.adapter, tracker: w.tracker ?? null })),
      candidates: this.candidates(),
      providers: providerViews(),
      auth,
      checkingAuth: this.check !== null,
      install: this.installStep,
      ready: this.workspaces.length > 0 && signedIn("gh") && signedIn("claude"),
    };
  }

  /** The sign-in check on its way: asking again joins it. */
  private check: Promise<void> | null = null;

  /**
   * Ask gh, Claude Code and the workspaces' tools who is signed in.
   * `installed`: the tool just installed, read again although it still says "installing".
   */
  checkAuth(installed?: AuthTool): Promise<void> {
    if (this.check && !installed) return this.check;
    const check: Promise<void> = this.readAuth(installed).finally(() => {
      if (this.check === check) this.check = null;
    });
    return (this.check = check);
  }

  private async readAuth(installed?: AuthTool) {
    // As an argument, not on stdin: no tool it runs can read the script, or wait for input.
    const proc = this.spawn(["bash", "-c", AUTH_STATUS_SCRIPT()], { stdin: "ignore" });
    // Whatever happens to a tool, the check ends: after a minute it goes on with no answer (signed out).
    const out = await Promise.race([new Response(proc.stdout).text(), Bun.sleep(60_000).then(() => (proc.kill(), ""))]);
    this.checked = true;
    for (const [tool, s] of Object.entries(readAuthStatus(out)) as [AuthTool, AuthStatus][]) {
      if (this.signIns.has(tool)) continue;
      if (this.authOf(tool).state === "installing" && tool !== installed) continue;
      this.setAuth(tool, { outdated: false, error: null, ...s, url: null, code: null, needsCode: false });
    }
  }

  /** Install a missing tool here; once it is there its row asks you to sign in. */
  installTool(tool: AuthTool) {
    const script = installScript(tool);
    if (!script) throw new HttpError(400, `jin cannot install ${describeTool(tool).label}; install it yourself`);
    if (this.authOf(tool).state === "installing") throw new HttpError(409, `${describeTool(tool).label} is already being installed`);
    const log: string[] = [];
    const say = (l: string) => {
      log.push(l);
      this.setAuth(tool, { installLog: log.slice(-8) });
    };
    this.setAuth(tool, { state: "installing", error: null, installLog: [], installed: false });
    void (async () => {
      let code = 1;
      try {
        const proc = this.spawn(["bash", "-s"], { stdin: new Blob([script]) });
        await Promise.all([lines(proc.stdout, say), lines(proc.stderr, say)]);
        code = await proc.exited;
      } catch (err) {
        say(err instanceof Error ? err.message : String(err));
      }
      // Still "installing" until it is read again: the page follows it until then.
      await this.checkAuth(tool).catch(() => {});
      const there = this.authOf(tool).state !== "missing" && this.authOf(tool).state !== "installing";
      this.setAuth(tool, there ? { installed: true, error: null } : { state: "missing", error: code === 0 && this.authOf(tool).outdated ? this.authOf(tool).error : code === 0 ? `${describeTool(tool).label} installed but is not on the PATH; see the log` : `installing ${describeTool(tool).label} failed; see the log` });
    })();
  }

  /** Sign in here, in a terminal (`script` gives the tool one), so it can open your browser. */
  signIn(tool: AuthTool) {
    this.signIns.get(tool)?.proc.kill();
    this.setAuth(tool, { installed: false, installLog: undefined });
    const cmd = `${PATH_LINE}; ${signInCommand(tool)}`;
    const argv = process.platform === "darwin" ? ["script", "-q", "/dev/null", "/bin/bash", "-c", cmd] : ["script", "-qfec", cmd, "/dev/null"];
    const proc = this.spawn(argv, { stdin: "pipe" });
    this.setAuth(tool, { state: "waiting", url: null, code: null, needsCode: false, error: null });
    const s = driveSignIn(proc, tool, (patch) => this.setAuth(tool, patch), async (ok) => {
      if (this.signIns.get(tool) !== s) return;
      this.signIns.delete(tool);
      if (ok) await this.checkAuth().catch(problems.catch("checking sign-ins"));
    });
    this.signIns.set(tool, s);
  }

  submitCode(tool: AuthTool, code: string) {
    const s = this.signIns.get(tool);
    if (!s) throw new HttpError(409, `no ${tool} sign-in is waiting`);
    if (!/^[\w#.~+/=-]{8,400}$/.test(code.trim())) throw new HttpError(400, "that does not look like a sign-in code");
    s.proc.stdin?.write(`${code.trim()}\r`);
    s.proc.stdin?.flush?.();
    this.setAuth(tool, { needsCode: false });
  }

  cancelSignIn(tool: AuthTool) {
    const s = this.signIns.get(tool);
    this.signIns.delete(tool);
    s?.proc.kill();
    void this.checkAuth().catch(problems.catch("checking sign-ins"));
  }

  /** Use the workspace at `path` (of the given kind, or whichever kind it is): writes its config and starts using it. */
  useWorkspace(path: string, providerId?: string): WorkspaceConfig {
    const root = expand(path.trim());
    const kinds = providers(this.config.home);
    const p = providerId ? kinds.find((x) => x.id === providerId) ?? provider(providerId, this.config.home) : kinds.find((x) => isWorkspaceAt(x, root, this.config.home));
    if (!p || !isWorkspaceAt(p, root, this.config.home)) throw new HttpError(400, `${root} is not a workspace jin can use (${kinds.map((x) => x.label).join(", ")})`);
    if (this.workspaces.some((w) => real(w.root) === real(root))) throw new HttpError(409, `jin already uses the workspace at ${root}`);
    const taken = new Set(this.workspaces.map((w) => w.id));
    const base = p.idFor?.(root) ?? p.defaultId;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const w: WorkspaceConfig = { id, adapter: p.id, root, github: { owners: p.owners(root) }, profile: {} };
    const dir = join(this.config.home, "workspaces");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.yaml`), workspaceYaml({ id, adapter: p.id, root, owners: w.github.owners }));
    this.addWorkspace(w);
    return w;
  }

  /** Install a workspace of this kind with its provider's installer (from `source`, when it takes one: a repo), then use it. */
  install(providerId?: string, source?: string) {
    if (this.installStep?.state === "running") throw new HttpError(409, "a workspace is already being installed");
    const p = providerId ? provider(providerId, this.config.home) : providers(this.config.home).find((x) => x.install);
    if (!p?.install) throw new HttpError(400, `jin cannot install a ${p?.label ?? "workspace"}; point it at one instead`);
    let plan: ReturnType<typeof installPlan>;
    try {
      plan = installPlan(p, source);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    const root = join(this.home, plan.root);
    if (this.workspaces.some((w) => real(w.root) === real(root))) throw new HttpError(409, `jin already uses the workspace at ${root}`);
    const step: Step = { id: "workspace", label: `Install ${p.label}`, state: "running", log: [], error: null };
    this.installStep = step;
    const say = (l: string) => {
      step.log.push(l);
      if (step.log.length > LOG_LINES) step.log.splice(0, step.log.length - LOG_LINES);
    };
    const script = `set -e\n${PATH_LINE}\nROOT=${JSON.stringify(root)}\nSOURCE=${JSON.stringify(plan.source ?? "")}\n${p.install.script}`;
    void (async () => {
      try {
        const proc = this.spawn(["bash", "-s"], { stdin: new Blob([script]) });
        await Promise.all([lines(proc.stdout, say), lines(proc.stderr, say)]);
        if ((await proc.exited) !== 0) throw new Error("the installer failed; see the log");
        this.useWorkspace(root, p.id);
        say(`jin now uses the workspace at ${root}`);
        step.state = "done";
      } catch (err) {
        step.state = "failed";
        step.error = err instanceof Error ? err.message : String(err);
      }
    })();
  }

  stopAll() {
    for (const s of this.signIns.values()) s.proc.kill();
  }
}

const tool = (t: string | undefined): AuthTool => {
  if (!t || !authTools().includes(t)) throw new HttpError(400, `sign-ins are for ${authTools().join(", ")}`);
  return t;
};

export function setupRoutes(router: Router, setup: LocalSetup) {
  router
    .on("GET", "/api/setup", async () => json(await setup.view()))
    // Answered at once, the check goes on (the view says so).
    .on("POST", "/api/setup/auth", async () => {
      void setup.checkAuth().catch(problems.catch("checking sign-ins"));
      return json(await setup.view(), 202);
    })
    .on("POST", "/api/setup/auth/:tool", async (_req, p) => {
      setup.signIn(tool(p.tool));
      return json(await setup.view(), 202);
    })
    .on("DELETE", "/api/setup/auth/:tool", async (_req, p) => {
      setup.cancelSignIn(tool(p.tool));
      return json(await setup.view());
    })
    .on("POST", "/api/setup/auth/:tool/install", async (_req, p) => {
      setup.installTool(tool(p.tool));
      return json(await setup.view(), 202);
    })
    .on("POST", "/api/setup/auth/:tool/code", async (req, p) => {
      const { code } = await body<{ code?: string }>(req);
      setup.submitCode(tool(p.tool), code ?? "");
      return json(await setup.view());
    })
    .on("POST", "/api/setup/workspace", async (req) => {
      const { path, provider: kind } = await body<{ path?: string; provider?: string }>(req);
      if (!path) throw new HttpError(400, "path is required");
      setup.useWorkspace(path, kind);
      return json(await setup.view(), 201);
    })
    .on("PUT", "/api/setup/workspace/:id/tracker", async (req, p) => {
      setup.setTracker(p.id!, String((await body<{ tracker?: string }>(req)).tracker ?? ""));
      return json({ ok: true });
    })
    .on("DELETE", "/api/setup/workspace/:id", async (_req, p) => {
      setup.forget(p.id!);
      return json(await setup.view());
    })
    .on("POST", "/api/setup/install", async (req) => {
      const b = await body<{ provider?: string; source?: string }>(req).catch(() => ({}) as { provider?: string; source?: string });
      setup.install(b.provider, b.source);
      return json(await setup.view(), 202);
    });
}
