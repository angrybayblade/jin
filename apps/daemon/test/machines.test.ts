import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDetections } from "../src/adapters";
import { AUTH_STATUS_SCRIPT, daemonScript, describeTool, installScript, machineId, machineRoutes, Machines, readAuthStatus, readSignIn, signInCommand, stripAnsi, validHost, webHost } from "../src/machines";
import { machineSetup } from "../src/config";
import { Router } from "../src/http";

test("a machine's id comes from its host, and never collides", () => {
  expect(machineId("tmp-jin.exe.xyz")).toBe("tmp-jin");
  expect(machineId("me@Dev_Box.example.com")).toBe("dev-box");
  expect(machineId("tmp-jin.exe.xyz", new Set(["tmp-jin"]))).toBe("tmp-jin-2");
  expect(machineId("local")).toBe("local-2");
});

test("only host names reach ssh, never options", () => {
  for (const ok of ["tmp-jin.exe.xyz", "me@10.0.0.4", "devbox"]) expect(validHost(ok)).toBe(true);
  for (const bad of ["-oProxyCommand=sh", "a b", "host;rm", "", "user@-x"]) expect(validHost(bad)).toBe(false);
});

test("reads gh's device code, answers its prompts once, and sees it finish", () => {
  let out = "? Authenticate Git with your GitHub credentials? (Y/n) ";
  expect(readSignIn("gh", out).answer).toEqual({ prompt: "git", keys: "Y\r" });
  out += "Yes\n! First copy your one-time code: DD66-018E\nPress Enter to open https://github.com/login/device in your browser... ";
  const r = readSignIn("gh", out);
  expect(r).toMatchObject({ url: "https://github.com/login/device", code: "DD66-018E", answer: { prompt: "enter", keys: "\r" }, done: false });
  expect(readSignIn("gh", `${out}\n\x1b[32m✓\x1b[0m Logged in as angrybayblade\n`)).toMatchObject({ done: true, account: "angrybayblade" });
});

test("reads Claude Code's sign-in link and waits for the code it gives back", () => {
  const url = "https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=abc";
  const r = readSignIn("claude", `Opening browser to sign in…\r\nIf the browser didn't open, visit: ${url}\r\nPaste code here if prompted > `);
  expect(r).toMatchObject({ url, needsCode: true, done: false });
  expect(readSignIn("claude", `visit: ${url}\nPaste code here if prompted > Login successful.\n`)).toMatchObject({ needsCode: false, done: true });
});

test("reads Doppler's auth code and declines to open a browser", () => {
  const r = readSignIn("doppler", "? Open the authorization page in your browser? (Y/n) No\nComplete authorization at https://dashboard.doppler.com/workplace/auth/cli\nYour auth code is:\nworm_dingo_strawberry_leopard_spokane\nWaiting...");
  expect(r).toMatchObject({ url: "https://dashboard.doppler.com/workplace/auth/cli", code: "worm_dingo_strawberry_leopard_spokane", answer: { prompt: "open", keys: "n\r" } });
});

test("reads who is signed in from the status probe", () => {
  expect(readAuthStatus("gh yes angrybayblade\nclaude no\ndoppler missing\n")).toEqual({
    gh: { state: "signed-in", account: "angrybayblade" },
    claude: { state: "signed-out", account: null },
    doppler: { state: "missing", account: null },
  });
  expect(stripAnsi("\x1b[1mhi\x1b[0m\r")).toBe("hi");
});

test("reads the workspaces found on a machine, and the ones jin there uses", () => {
  const out = [
    "cws FOUND 11 /home/me/composio-workspace",
    "cws PREFERRED 12 /home/me/Workspace/composio-workspace",
    "cws FOUND 12 /home/me/workspace/composio-workspace", // the same folder, another spelling
    "git FOUND 13 /home/me/src/app",
    "cws USING 0 /home/me/composio-workspace",
    "noise",
  ].join("\n");
  expect(readDetections(out)).toEqual({
    found: [
      { provider: "cws", root: "/home/me/Workspace/composio-workspace", preferred: true }, // the tooling's own first
      { provider: "cws", root: "/home/me/composio-workspace", preferred: false },
      { provider: "git", root: "/home/me/src/app", preferred: false },
    ],
    using: ["/home/me/composio-workspace"],
  });
  expect(readDetections("")).toEqual({ found: [], using: [] });
});

test("a machine removed while its tunnel opens stays gone, and its health check never throws", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Machines } = await import("../src/machines");
  const home = mkdtempSync(join(tmpdir(), "jin-mach-"));
  mkdirSync(join(home, "machines"));
  const record = { id: "gone", host: "gone.example", label: "gone", remotePort: 7317, localPort: null, token: "t", createdAt: new Date().toISOString(), version: null, workspace: null, system: null };
  const file = join(home, "machines", "gone.json");
  writeFileSync(file, JSON.stringify(record));
  const spawned: string[][] = [];
  const never = new Promise<number>(() => {});
  const spawn = ((cmd: string[]) => (spawned.push(cmd), { exited: never, kill() {}, stdout: new ReadableStream(), stderr: new ReadableStream() })) as never;
  const m = new Machines({ home } as never, [], spawn);
  // Removed while the tunnel looks for a free port: no ssh starts afterwards.
  const opening = m.openTunnel("gone");
  await m.remove("gone");
  await opening;
  expect(spawned).toEqual([]);
  // Open, then its record vanishes behind jin's back: the next health check drops the line.
  writeFileSync(file, JSON.stringify(record));
  await m.openTunnel("gone");
  rmSync(file);
  await (m as unknown as { probe(id: string): Promise<void> }).probe("gone");
  expect((m as unknown as { tunnels: Map<string, unknown> }).tunnels.size).toBe(0);
  m.closeTunnel("gone");
  rmSync(home, { recursive: true, force: true });
});

test("a machine forgotten while its line back fails is not dialled again (no throw from the retry)", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Machines } = await import("../src/machines");
  const home = mkdtempSync(join(tmpdir(), "jin-mach-"));
  mkdirSync(join(home, "machines"));
  const record = { id: "hub", host: "hub.example", label: "hub", remotePort: 7317, localPort: null, token: "t", createdAt: new Date().toISOString(), version: null, workspace: null, system: null, home: true, reversePort: 24000 };
  writeFileSync(join(home, "machines", "hub.json"), JSON.stringify(record));
  // The line back (-R) fails at once; what ssh says comes only when the test lets it.
  let say: (s: string) => void = () => {};
  const reverse: string[][] = [];
  const spawn = ((cmd: string[]) => {
    const back = cmd.includes("-R");
    if (back) reverse.push(cmd);
    const stderr = new ReadableStream({ start: (c) => void (say = (s) => (c.enqueue(new TextEncoder().encode(s)), c.close())) });
    return { exited: back ? Promise.resolve(255) : new Promise<number>(() => {}), kill() {}, stdout: new ReadableStream(), stderr: back ? stderr : new ReadableStream() };
  }) as never;
  const m = new Machines({ home } as never, [], spawn);
  m.identity = { id: "laptop", label: "laptop", port: 7417, token: "x" };
  await m.openTunnel("hub");
  expect(reverse.length).toBe(1);
  await Bun.sleep(10);
  await m.remove("hub");
  say("Error: remote port forwarding failed for listen port 24000");
  await Bun.sleep(700);
  expect(reverse.length).toBe(1);
  m.stopAll();
  rmSync(home, { recursive: true, force: true });
});

test("Codex signs in with a device code: the link and the code are read from what it prints", () => {
  const out = [
    "Welcome to Codex [v0.169.0]",
    "Follow these steps to sign in with ChatGPT using device code authorization:",
    "1. Open this link in your browser and sign in to your account",
    "   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m",
    "2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m",
    "   \x1b[94mYWG8-DC4LF\x1b[0m",
  ].join("\n");
  expect(readSignIn("codex", out)).toMatchObject({ url: "https://auth.openai.com/codex/device", code: "YWG8-DC4LF", done: false });
  expect(readSignIn("codex", `${out}\nSuccessfully logged in\n`).done).toBe(true);
  expect(readAuthStatus("gh yes a\ncodex yes ChatGPT\n").codex).toEqual({ state: "signed-in", account: "ChatGPT" });
  expect(readAuthStatus("codex no\n").codex).toEqual({ state: "signed-out", account: null });
});

test("opencode signs in with ChatGPT's device code; pi and opencode report the providers they hold credentials for", () => {
  expect(signInCommand("opencode")).toBe("opencode auth login openai --method chatgpt-headless --standalone");
  const out = ["┌  Connect an integration", "│", "◇  Authorization started", "│", "●  Enter code: Z6OG-6058V", "│", "●  \x1b[36mhttps://auth.openai.com/codex/device\x1b[0m", "│", "◇  Waiting for authorization..."].join("\n");
  expect(readSignIn("opencode", out)).toMatchObject({ url: "https://auth.openai.com/codex/device", code: "Z6OG-6058V", done: false });
  expect(readAuthStatus("pi yes openai-codex, anthropic\nopencode no\n")).toMatchObject({
    pi: { state: "signed-in", account: "openai-codex, anthropic" },
    opencode: { state: "signed-out", account: null },
  });
  expect(describeTool("opencode")).toMatchObject({ providers: true, optional: true });
  // pi signs in only in its own terminal: the list says how, and offers no sign-in.
  expect(describeTool("pi")).toMatchObject({ providers: true, signInHint: expect.stringContaining("/login") });
});

test("a development copy sets itself up on a machine beside the real jin: its own home, port and service", () => {
  const real = daemonScript(7317, "http://127.0.0.1:3917");
  expect(real).toContain('H="$HOME/.jin"');
  expect(real).toContain("jin-daemon.service");
  const dev = daemonScript(7318, "http://127.0.0.1:3937", machineSetup({ home: ".jin-dev", port: 7318, service: "jin-dev-daemon", source: "worktree" }));
  expect(dev).toContain('H="$HOME/.jin-dev"; export JIN_HOME="$H"');
  expect(dev).toContain("~/.config/systemd/user/jin-dev-daemon.service");
  expect(dev).toContain("Environment=JIN_HOME=$H");
  expect(dev).toContain("systemctl --user restart jin-dev-daemon");
  expect(dev).not.toMatch(/~\/\.jin\b|jin-daemon\b/);
  expect(() => machineSetup({ home: "../etc" })).toThrow("machines.home");
  expect(() => machineSetup({ service: "x; rm -rf /" })).toThrow("machines.service");
  expect(machineSetup(undefined)).toEqual({ home: ".jin", port: 7317, service: "jin-daemon", source: "committed" });
});

test("a machine jin sets up runs no desk of its own, unless it is the home", () => {
  expect(daemonScript(7317, "http://127.0.0.1:3917")).toContain('[ -f "$H/not-home" ] || date -u +%FT%TZ > "$H/not-home"');
  const home = daemonScript(7317, "http://127.0.0.1:3917", undefined, true);
  expect(home).toContain('rm -f "$H/not-home"');
  expect(home).not.toContain('> "$H/not-home"');
});

test("gh installs from GitHub's release into ~/.local/bin, with no root; Codex has no installer yet", () => {
  const gh = installScript("gh")!;
  expect(gh).toContain("install_gh");
  expect(gh).toContain("https://github.com/cli/cli/releases/download/v$v");
  expect(gh).toContain('"$HOME/.local/bin/gh"');
  expect(installScript("claude")).toContain("https://claude.ai/install.sh");
  expect(installScript("codex")).toBeNull();
  expect(describeTool("gh").installable).toBe(true);
  expect(describeTool("pi").installable).toBe(false);
});

test("a Claude Code from before `claude auth` is never asked \"auth status\" (it would run a turn on it), and asks for an update", async () => {
  const home = mkdtempSync(join(tmpdir(), "jin-auth-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const asked = join(home, "asked");
  const claude = (auth: boolean) =>
    writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$*" >> ${asked}\ncase "$*" in\n"auth --help") echo "Usage: claude ${auth ? "auth [options]" : "[options] [command] [prompt]"}" ;;\n--version) echo "2.1.19 (Claude Code)" ;;\n"auth status") echo '{ "loggedIn": true, "email": "me@example.com" }' ;;\nesac\n`, { mode: 0o755 });
  const check = async () => {
    const p = Bun.spawn(["bash", "-c", AUTH_STATUS_SCRIPT()], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "ignore" });
    return readAuthStatus(await new Response(p.stdout).text()).claude;
  };
  claude(false);
  expect(await check()).toEqual({ state: "missing", account: null, outdated: true, error: "Claude Code 2.1.19 is too old for jin to sign in or to tell who is signed in; update it" });
  expect(readFileSync(asked, "utf8")).not.toContain("auth status");
  claude(true);
  expect(await check()).toEqual({ state: "signed-in", account: "me@example.com" });
});

test("checking sign-ins answers at once, and asking again meanwhile joins the check running", async () => {
  const home = mkdtempSync(join(tmpdir(), "jin-auth-"));
  mkdirSync(join(home, "machines"));
  writeFileSync(join(home, "machines", "box.json"), JSON.stringify({ id: "box", host: "box", label: "box", remotePort: 7317, localPort: null, token: "t", createdAt: "2026-12-15T00:00:00Z", version: null, workspace: null, system: null }));
  let answer!: () => void;
  const slow = new Promise<void>((r) => (answer = r));
  let ran = 0;
  const spawn = (() => {
    ran++;
    return { stdin: null, stdout: new ReadableStream({ async start(c) { await slow; c.enqueue(new TextEncoder().encode("claude yes me@example.com\n")); c.close(); } }), stderr: new Response("").body, exited: slow.then(() => 0), kill() {} };
  }) as never;
  const machines = new Machines({ home, machines: { port: 7317, home: ".jin" } } as never, [], spawn);
  const router = new Router();
  machineRoutes(router, machines);
  const ask = async () => {
    const path = "/api/machines/box/auth";
    const { handler, params } = router.match("POST", path)!;
    return handler(new Request(`http://x${path}`, { method: "POST" }), params, new URL(`http://x${path}`));
  };
  const first = (await (await ask()).json()) as { checkingAuth: boolean };
  expect(first.checkingAuth).toBe(true);
  await ask();
  expect(ran).toBe(1);
  answer();
  for (let i = 0; i < 100 && machines.view("box").checkingAuth; i++) await Bun.sleep(5);
  expect(machines.view("box").auth.find((a) => a.tool === "claude")).toMatchObject({ state: "signed-in", account: "me@example.com" });
});

test("only a domain name of yours is an address jin is reached at: not this machine's names, an address, or exe.dev's", () => {
  expect(webHost("jin.example.com")).toBe("jin.example.com");
  expect(webHost(" https://Jin.Example.com/desk ")).toBe("jin.example.com");
  for (const bad of ["", "jin", "localhost", "jin.localhost", "box.local", "127.0.0.1", "[::1]", "jin.example.com:8000", "jin.example.com;id", "-x.example.com", "a b.com", "vm.exe.xyz"]) expect(() => webHost(bad)).toThrow();
});

test("Reach from web: the web app goes on the home, for that name only; a failure is told, and turning it off takes it off", async () => {
  const home = mkdtempSync(join(tmpdir(), "jin-web-"));
  mkdirSync(join(home, "machines"));
  const file = (id: string) => join(home, "machines", `${id}.json`);
  const record = { host: "box", label: "Box", remotePort: 7317, localPort: null, token: "t", createdAt: "2026-12-15T00:00:00Z", version: null, workspace: null, system: null };
  writeFileSync(file("box"), JSON.stringify({ id: "box", ...record, home: true }));
  writeFileSync(file("other"), JSON.stringify({ id: "other", ...record }));
  const ran: { cmd: string[]; script: string }[] = [];
  let result = { code: 0, out: "==> building the web app\n" };
  const spawn = ((cmd: string[], opts: { stdin?: Blob } = {}) => {
    const run = { cmd, script: "" };
    ran.push(run);
    const { code, out } = result;
    return { stdin: null, stdout: new Response(out).body, stderr: new Response("").body, exited: Promise.resolve(opts.stdin?.text()).then((t) => ((run.script = t ?? ""), code)), kill() {} };
  }) as never;
  const machines = new Machines({ home, machines: { port: 7317, home: ".jin", service: "jin-daemon" } } as never, [], spawn);
  const up = (id: string) => (machines as unknown as { tunnels: Map<string, unknown> }).tunnels.set(id, { state: "up", proc: null, stopped: false, backoff: 1, timer: null });
  const settled = async () => {
    for (let i = 0; i < 200 && machines.view("box").webStep?.state === "running"; i++) await Bun.sleep(5);
    return machines.view("box");
  };
  // Only the home, and only once it is connected.
  up("other");
  expect(machines.setWeb("other", "jin.example.com")).rejects.toThrow("not this jin's home");
  expect(machines.setWeb("box", "jin.example.com")).rejects.toThrow("not connected");
  up("box");
  const started = await machines.setWeb("box", "https://jin.example.com/");
  expect(started.webStep?.state).toBe("running");
  expect(started.web).toEqual({ host: "jin.example.com", port: 3917, since: null });
  // One at a time.
  expect(machines.setWeb("box", "two.example.com")).rejects.toThrow("being set up");
  const on = await settled();
  expect(on.webStep).toMatchObject({ state: "done", log: ["building the web app"] });
  expect(on.web?.since).toBeString();
  const cmd = ran.at(-1)!.cmd;
  expect(cmd.slice(cmd.indexOf("box"))).toEqual(["box", "--host", "jin.example.com", "--port", "3917", "--home", ".jin", "--daemon", "jin-daemon"]);
  expect(cmd).not.toContain("--email");
  // Failed: why, and it does not pass for being on (after a restart of jin either).
  result = { code: 1, out: "==> starting it\nthe web app did not start:\nport in use\n" };
  await machines.setWeb("box", "new.example.com");
  const failed = await settled();
  expect(failed.webStep).toMatchObject({ state: "failed", error: "the web app did not start:\nport in use" });
  expect(JSON.parse(readFileSync(file("box"), "utf8")).web).toEqual({ host: "new.example.com", port: 3917, since: null });
  // Off, but the machine did not stop it: it still says it is there.
  expect(machines.setWeb("box", null)).rejects.toThrow("still open at new.example.com");
  await Bun.sleep(5);
  expect(machines.view("box").web?.host).toBe("new.example.com");
  result = { code: 0, out: "" };
  expect((await machines.setWeb("box", null)).web).toBeNull();
  expect(ran.at(-1)!.script).toContain("disable --now jin-web");
});

test("names: another machine is renamed here and keeps that name when it attaches again; this machine's own name is told to the home", async () => {
  const { rmSync } = await import("node:fs");
  const { ownName } = await import("../src/machines");
  const home = mkdtempSync(join(tmpdir(), "jin-names-"));
  mkdirSync(join(home, "machines"));
  const never = new Promise<number>(() => {});
  const spawn = (() => ({ exited: never, kill() {}, stdout: new ReadableStream(), stderr: new ReadableStream() })) as never;
  const machines = new Machines({ home, machines: { port: 7317 } } as never, [], spawn);
  const router = new Router();
  machineRoutes(router, machines);
  const call = async (method: string, path: string, body: unknown) => {
    const url = new URL(`http://x${path}`);
    const m = router.match(method, url.pathname)!;
    const req = new Request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const res = await Promise.resolve(m.handler(req, m.params, url)).catch((err: { status?: number; message: string }) => Response.json({ error: err.message }, { status: err.status ?? 500 }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  // A machine that attached itself under its hostname.
  machines.attach({ id: "mbp", label: "mbp", port: 40123, token: "t" });
  expect((await call("PUT", "/api/machines/mbp/name", { name: "  Work   laptop " })).body).toMatchObject({ label: "Work laptop", renamed: true });
  for (const bad of ["", "   ", "x".repeat(41)]) expect((await call("PUT", "/api/machines/mbp/name", { name: bad })).status).toBe(400);
  // It attaches again (a restart, a new line back): the name given here stays.
  machines.attach({ id: "mbp", label: "mbp", port: 40123, token: "t" });
  expect(machines.view("mbp").label).toBe("Work laptop");
  // Not renamed here: the name it gives itself, each time.
  machines.attach({ id: "box", label: "box", port: 40124, token: "t" });
  machines.attach({ id: "box", label: "Studio Mac", port: 40124, token: "t" });
  expect(machines.view("box")).toMatchObject({ label: "Studio Mac", host: "box" });
  // This machine: a name of its own (in $JIN_HOME/name, not part of the home), and back to none.
  machines.identity = { id: "here", label: "here-host", port: 7317, token: "t" };
  expect((await call("PUT", "/api/name", { name: "Desk Mac" })).body).toEqual({ name: "Desk Mac" });
  expect(ownName(home)).toBe("Desk Mac");
  expect(machines.identity.label).toBe("Desk Mac");
  expect((await call("PUT", "/api/name", { name: null })).body).toEqual({ name: null });
  expect(ownName(home)).toBeNull();
  for (const id of ["mbp", "box"]) machines.closeTunnel(id);
  rmSync(home, { recursive: true, force: true });
});
