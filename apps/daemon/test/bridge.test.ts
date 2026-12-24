import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as sdk from "../../../packages/workspace-bridge/src";
import { isWorkspaceAt, provider, providers } from "../src/adapters";
import { PROTOCOL, UNSUPPORTED } from "../src/adapters/bridge";
import { problems } from "../src/problems";

const base = realpathSync(mkdtempSync(join(tmpdir(), "jin-bridge-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const EXAMPLE = resolve(import.meta.dir, "../../../packages/workspace-bridge/examples/folders.ts");

/** A jin folder with these bridges in it (name -> a file to link, or a shell script to write). */
function jinHome(name: string, bridges: Record<string, { link: string } | { sh: string }>) {
  const home = join(base, name);
  mkdirSync(join(home, "bridges"), { recursive: true });
  for (const [n, b] of Object.entries(bridges)) {
    const file = join(home, "bridges", n);
    if ("link" in b) symlinkSync(b.link, file);
    else {
      writeFileSync(file, `#!/bin/sh\n${b.sh}\n`);
      chmodSync(file, 0o755);
    }
  }
  return home;
}

/** A workspace folder of plain folders. */
function folders(name: string, repos: string[]) {
  const root = join(base, name);
  for (const r of repos) {
    mkdirSync(join(root, r), { recursive: true });
    writeFileSync(join(root, r, "README"), `${r}\n`);
  }
  return root;
}

test("jin speaks the protocol version the SDK describes", () => {
  expect(PROTOCOL).toBe(sdk.PROTOCOL);
  expect(UNSUPPORTED).toBe(sdk.UNSUPPORTED);
});

test("a bridge built with the SDK is a kind of workspace like the built-in ones: setup, repos, tasks made and removed, its brief", async () => {
  const home = jinHome("home-folders", { folders: { link: EXAMPLE } });
  const root = folders("ws-folders", ["api", "web"]);

  const kinds = providers(home);
  expect(kinds.map((k) => k.id)).toEqual(["cws", "git", "folders"]);
  const p = provider("folders", home);
  expect(p.label).toBe("Folders");
  expect(p.taskKinds.map((k) => k.id)).toEqual(["change", "scratch"]);
  expect(isWorkspaceAt(p, root, home)).toBe(true);
  expect(isWorkspaceAt(p, join(base, "nowhere"), home)).toBe(false);
  expect(p.idFor?.(root)).toBe("ws-folders");

  const adapter = p.create({ id: "f", adapter: "folders", root, github: { owners: [] }, profile: {} });
  expect((await adapter.repos()).map((r) => [r.name, r.branch])).toEqual([
    ["api", "main"],
    ["web", "main"],
  ]);
  expect(adapter.listTasks()).toEqual([]);

  const lines: string[] = [];
  const t = await adapter.startTask({ id: "T-1", kind: "change", repos: ["api"], slug: "Fix it" }, { onOutput: (l) => lines.push(l) });
  expect(t).toEqual({ root: join(root, ".tasks", "T-1"), dirs: { api: join(root, ".tasks", "T-1", "api") } });
  expect(existsSync(join(t.dirs.api!, "README"))).toBe(true);
  expect(lines).toEqual(["copying api", `task T-1 ready at ${t.root}`]);
  // Listed at once (read again after making it), with what the bridge left out filled in.
  expect(adapter.listTasks()).toMatchObject([{ id: "T-1", kind: "change", type: null, slug: "Fix it", repos: ["api"], dirs: { api: t.dirs.api }, branch: null }]);

  // jin numbers scratch tasks for a bridge, as for a git workspace.
  const id = await adapter.nextTaskId!("scratch");
  expect(id).toMatch(/^EXP-\d{4}01$/);
  const s = await adapter.startTask({ id, kind: "scratch", repos: ["web"], slug: "" });

  // The bridge's brief, with jin's scratch rule first.
  expect(adapter.agentBrief({ id: "T-1", kind: "change", root: t.root, repos: ["api"] })).toMatchObject({ start: expect.stringContaining("a copy of each folder"), rules: [expect.stringContaining("not git checkouts")] });
  expect(adapter.agentBrief({ id, kind: "scratch", root: s.root, repos: ["web"] }).rules?.[0]).toContain("scratch task");

  await expect(adapter.startTask({ id: "T-1", kind: "change", repos: ["api"], slug: "" })).rejects.toThrow("task T-1 already exists");
  await adapter.removeTask("T-1");
  expect(existsSync(t.root)).toBe(false);
  expect(adapter.listTasks().map((x) => x.id)).toEqual([id]);
});

// A bridge in plain sh, with none of the optional commands.
const MINIMAL = `
case "$1" in
  repos) echo '{"repos":[{"name":"one","path":"'"$PWD"'/one","github":"acme/one"}],"later":true}' ;;
  tasks) echo '{"tasks":[{"id":"A-1","root":"'"$PWD"'/t/A-1","repos":["one"]},{"id":"../bad","root":"/x"},{"id":"B-2","root":"relative"}]}' ;;
  start) cat >/dev/null; echo "making it" >&2; echo '{"root":"'"$PWD"'/t/new"}' ;;
  remove) echo '{"error":"cannot remove A-1: it has changes"}'; exit 3 ;;
  *) exit 64 ;;
esac`;

test("a bridge with only the four required commands: the defaults fill in, bad tasks are left out, its errors are shown", async () => {
  const home = jinHome("home-min", { min: { sh: MINIMAL } });
  const root = folders("ws-min", ["one"]);
  const p = provider("min", home);
  expect(p).toMatchObject({ id: "min", label: "min", description: "a workspace served by the min bridge" });
  expect(p.taskKinds).toEqual([{ id: "change", label: "Change", autoId: false, idHint: "TASK-1" }]);
  expect(p.owners(root)).toEqual(["acme"]);

  const adapter = p.create({ id: "m", adapter: "min", root, github: { owners: [] }, profile: {} });
  expect(await adapter.repos()).toEqual([{ name: "one", path: join(root, "one"), branch: "main", description: "", github: "acme/one" }]);
  const before = problems.recent().length;
  expect(adapter.listTasks()).toMatchObject([{ id: "A-1", slug: "A-1", kind: "change", dirs: { one: join(root, "t", "A-1", "one") } }]);
  expect(problems.recent()[0]?.message).toContain("left out tasks jin cannot use");
  expect(problems.recent().length).toBe(before + 1);

  // No brief command: a plain one.
  expect(adapter.agentBrief({ id: "A-1", kind: "change", root: join(root, "t", "A-1"), repos: ["one"] }).start).toContain("with a checkout of each of its repos (one)");
  const said: string[] = [];
  expect(await adapter.startTask({ id: "N-1", kind: "change", repos: ["one"], slug: "x" }, { onOutput: (l) => said.push(l) })).toEqual({ root: join(root, "t", "new"), dirs: { one: join(root, "t", "new", "one") } });
  expect(said).toEqual(["making it"]);
  await expect(adapter.removeTask("A-1")).rejects.toThrow("min remove failed (3): cannot remove A-1: it has changes");
});

// The guide's "any language" example, read from the README, so the guide cannot drift from what jin accepts.
const README = resolve(import.meta.dir, "../../../packages/workspace-bridge/README.md");
const guideSh = () => {
  const after = readFileSync(README, "utf8").split("## Writing one in any language")[1] ?? "";
  return after.match(/```sh\n([\s\S]*?)```/)?.[1] ?? "";
};

test.skipIf(!Bun.which("jq"))("the guide's sh bridge works as written: repos, a task made, listed and removed, the defaults without describe", async () => {
  const sh = guideSh();
  expect(sh).toContain('case "$1" in');
  const home = jinHome("home-guide", { guide: { sh } });
  const root = folders("ws-guide", ["api", "web"]);
  const p = provider("guide", home);
  // Without describe, the kind is named after the file and has change tasks only.
  expect(p).toMatchObject({ id: "guide", label: "guide" });
  expect(p.taskKinds.map((k) => k.id)).toEqual(["change"]);

  const adapter = p.create({ id: "g", adapter: "guide", root, github: { owners: [] }, profile: {} });
  expect((await adapter.repos()).map((r) => [r.name, r.path])).toEqual([
    ["api", join(root, "api")],
    ["web", join(root, "web")],
  ]);
  const said: string[] = [];
  const t = await adapter.startTask({ id: "T-1", kind: "change", repos: ["api"], slug: "try" }, { setup: false, onOutput: (l) => said.push(l) });
  expect(t).toEqual({ root: join(root, ".tasks", "T-1"), dirs: { api: join(root, ".tasks", "T-1", "api") } });
  expect(said).toEqual(["copying api"]);
  expect(existsSync(join(t.dirs.api!, "README"))).toBe(true);
  expect(adapter.listTasks()).toMatchObject([{ id: "T-1", slug: "try", repos: ["api"], root: t.root }]);
  await adapter.removeTask("T-1");
  expect(adapter.listTasks()).toEqual([]);
});

test("a bridge newer than jin, one named like a built-in kind, and a missing one", () => {
  const home = jinHome("home-odd", {
    future: { sh: `[ "$1" = describe ] && { echo '{"protocol":2,"label":"Future"}'; exit 0; }; echo '{"repos":[]}'` },
    git: { sh: `echo '{}'` },
  });
  const future = provider("future", home);
  expect(future.label).toBe("Future");
  expect(() => future.create({ id: "x", adapter: "future", root: base, github: { owners: [] }, profile: {} })).toThrow("speaks protocol 2, newer than this jin's (1)");
  // The built-in git wins; the bridge named git is not used.
  expect(providers(home).filter((p) => p.id === "git")).toHaveLength(1);
  expect(provider("git", home).label).toBe("Git repo");
  expect(() => provider("gone", home)).toThrow("unknown workspace kind gone");
});

test("the SDK's runner: a reply per command, 64 for one it does not have, errors as JSON", async () => {
  const run = async (args: string[], stdin = "") => {
    let out = "";
    let err = "";
    const code = await sdk.runBridge(
      { repos: () => [{ name: "a", path: "/a" }], tasks: () => [], start: (_r, say) => (say("hi"), { root: "/t" }), remove: () => { throw new Error("nope"); } },
      { args, stdin: async () => stdin, stdout: (t) => (out += t), stderr: (t) => (err += t) },
    );
    return { code, out: out ? JSON.parse(out) : null, err };
  };
  expect(await run(["describe"])).toMatchObject({ code: 0, out: { protocol: 1, commands: [] } });
  expect(await run(["repos"], '{"protocol":1,"workspace":{"id":"w","root":"/w"}}')).toMatchObject({ code: 0, out: { repos: [{ name: "a" }] } });
  expect(await run(["start"], "{}")).toMatchObject({ code: 0, out: { root: "/t" }, err: "hi\n" });
  expect(await run(["remove"], "{}")).toMatchObject({ code: 1, out: { error: "nope" } });
  expect((await run(["brief"])).code).toBe(64);
  expect((await run(["teleport"])).code).toBe(64);
});
