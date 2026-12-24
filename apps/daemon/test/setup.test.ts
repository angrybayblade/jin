import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config, WorkspaceConfig } from "../src/config";
import { LocalSetup } from "../src/setup";

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "jin-setup-"));
  const home = join(base, "user");
  const jinHome = join(base, "jin");
  const ws = join(home, "Workspace", "composio-workspace");
  mkdirSync(join(ws, "bin"), { recursive: true });
  writeFileSync(join(ws, "workspace.yaml"), "repos: {}\n");
  writeFileSync(join(ws, "bin", "cws"), "#!/bin/sh\n");
  mkdirSync(join(home, "composio-workspace"), { recursive: true }); // not a workspace: no workspace.yaml
  const config = { home: jinHome } as Config;
  const workspaces: WorkspaceConfig[] = [];
  const added: WorkspaceConfig[] = [];
  const setup = new LocalSetup(config, workspaces, (w) => (workspaces.push(w), added.push(w)), undefined, home);
  return { setup, ws, jinHome, workspaces, added };
}

test("finds a cws workspace in the usual places, and only real ones", () => {
  const { setup, ws } = fixture();
  expect(setup.candidates()).toEqual([{ provider: "cws", root: realpathSync(ws), preferred: false }]);
});

test("using a workspace writes its profile and makes it live at once", () => {
  const { setup, ws, jinHome, workspaces, added } = fixture();
  setup.useWorkspace(ws);
  expect(added.map((w) => [w.id, w.adapter, w.root])).toEqual([["composio", "cws", ws]]);
  const yaml = readFileSync(join(jinHome, "workspaces", "composio.yaml"), "utf8");
  expect(yaml).toContain(`root: ${ws}`);
  expect(yaml).toContain("adapter: cws");
  expect(setup.candidates()).toEqual([]);
  expect(() => setup.useWorkspace(ws)).toThrow("jin already uses the workspace");
  expect(workspaces).toHaveLength(1);
});

test("the workspace cws belongs to comes first, wherever it is", () => {
  const { setup, ws } = fixture();
  const home = join(ws, "..", "..");
  const elsewhere = join(home, "projects", "cw");
  mkdirSync(join(elsewhere, "bin"), { recursive: true });
  writeFileSync(join(elsewhere, "workspace.yaml"), "repos: {}\n");
  writeFileSync(join(elsewhere, "bin", "cws"), "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  symlinkSync(join(elsewhere, "bin", "cws"), join(home, ".local", "bin", "cws"));
  expect(setup.candidates()).toEqual([
    { provider: "cws", root: realpathSync(elsewhere), preferred: true },
    { provider: "cws", root: realpathSync(ws), preferred: false },
  ]);
});

test("refuses a folder that is no kind of workspace jin knows", () => {
  const { setup } = fixture();
  expect(() => setup.useWorkspace("/nonexistent/place")).toThrow("is not a workspace jin can use");
});

test("stopping using a workspace forgets it (its files stay), not while it has open tasks", async () => {
  const { existsSync } = await import("node:fs");
  const base = mkdtempSync(join(tmpdir(), "jin-setup-"));
  const home = join(base, "user");
  const jinHome = join(base, "jin");
  const ws = join(home, "Workspace", "composio-workspace");
  mkdirSync(join(ws, "bin"), { recursive: true });
  writeFileSync(join(ws, "workspace.yaml"), "repos: {}\n");
  writeFileSync(join(ws, "bin", "cws"), "#!/bin/sh\n");
  const workspaces: WorkspaceConfig[] = [];
  let open = 1;
  const setup = new LocalSetup(
    { home: jinHome } as Config,
    workspaces,
    (w) => workspaces.push(w),
    undefined,
    home,
    (id) => workspaces.splice(workspaces.findIndex((w) => w.id === id), 1),
    () => open,
  );
  setup.useWorkspace(ws);
  expect(() => setup.forget("composio")).toThrow("1 task still open");
  open = 0;
  setup.forget("composio");
  expect(workspaces).toHaveLength(0);
  expect(existsSync(join(jinHome, "workspaces", "composio.yaml"))).toBe(false);
  expect(existsSync(join(ws, "workspace.yaml"))).toBe(true);
  expect(() => setup.forget("composio")).toThrow("jin uses no workspace composio");
  // Added again, it is the same as before.
  setup.useWorkspace(ws);
  expect(workspaces.map((w) => w.id)).toEqual(["composio"]);
});

test("a missing gh installs from jin, shows what it printed, then asks to sign in", async () => {
  const base = mkdtempSync(join(tmpdir(), "jin-setup-"));
  let there = false;
  const out = (text: string, code = 0) => ({ stdout: new Response(text).body, stderr: new Response("").body, exited: Promise.resolve(code), kill() {} });
  const spawn = ((cmd: string[]) => {
    if (cmd[0] === "bash" && cmd[1] === "-s") return (there = true), out("installing gh\ngh 2.99.0, in ~/.local/bin\n");
    return out(there ? "gh no\nclaude yes me@example.com\n" : "gh missing\nclaude yes me@example.com\n");
  }) as never;
  const setup = new LocalSetup({ home: join(base, "jin") } as Config, [], () => {}, spawn, join(base, "user"));
  const gh = async () => (await setup.view()).auth.find((a) => a.tool === "gh")!;
  expect(await gh()).toMatchObject({ state: "missing", installable: true });
  expect((await setup.view()).auth.find((a) => a.tool === "codex")!.installable).toBe(false);
  expect(() => setup.installTool("codex")).toThrow("jin cannot install Codex");
  setup.installTool("gh");
  expect((await gh()).state).toBe("installing");
  for (let i = 0; i < 50 && (await gh()).state === "installing"; i++) await Bun.sleep(5);
  expect(await gh()).toMatchObject({ state: "signed-out", installed: true, error: null, installLog: ["installing gh", "gh 2.99.0, in ~/.local/bin"] });
});

test("an install that leaves the tool missing says so", async () => {
  const base = mkdtempSync(join(tmpdir(), "jin-setup-"));
  const out = (text: string, code = 0) => ({ stdout: new Response(text).body, stderr: new Response("").body, exited: Promise.resolve(code), kill() {} });
  const spawn = ((cmd: string[]) => (cmd[1] === "-s" ? out("gh: no release for riscv64\n", 1) : out("gh missing\n"))) as never;
  const setup = new LocalSetup({ home: join(base, "jin") } as Config, [], () => {}, spawn, join(base, "user"));
  setup.installTool("gh");
  const gh = async () => (await setup.view()).auth.find((a) => a.tool === "gh")!;
  for (let i = 0; i < 50 && (await gh()).state === "installing"; i++) await Bun.sleep(5);
  expect(await gh()).toMatchObject({ state: "missing", error: "installing GitHub (gh) failed; see the log", installLog: ["gh: no release for riscv64"] });
});

test("a workspace's tracker is set live, and only its tracker line in the file changes", () => {
  const { setup, ws, jinHome, workspaces } = fixture();
  setup.useWorkspace(ws);
  const file = join(jinHome, "workspaces", "composio.yaml");
  const before = readFileSync(file, "utf8");
  setup.setTracker("composio", "plane");
  expect(readFileSync(file, "utf8")).toBe(`${before.replace(/\n*$/, "\n")}tracker: plane\n`);
  expect(workspaces[0]!.tracker).toBe("plane");
  setup.setTracker("composio", "none");
  expect(readFileSync(file, "utf8")).toBe(`${before.replace(/\n*$/, "\n")}tracker: none\n`);
  expect(workspaces[0]!.tracker).toBeNull();
  expect(() => setup.setTracker("composio", "jira")).toThrow("tracker must be one of linear, github, plane, none");
  expect(() => setup.setTracker("nope", "plane")).toThrow("jin uses no workspace nope");
});
