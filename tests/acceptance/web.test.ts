import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, scripted, setupEnv, startDaemon, until, WEB_DIST, WEB_ORIGIN, WEB_PORT, type Daemon, type Env } from "./helpers";

const WEB = join(REPO, "apps/web");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

let env: Env;
let d: Daemon;
let web: ReturnType<typeof Bun.spawn> | undefined;
let built = false;

beforeAll(async () => {
  env = setupEnv();
  d = await startDaemon(env);
  await d.json("/api/collect/github", { method: "POST" });
  await d.json("/api/workspaces/composio/tasks", { method: "POST", json: { id: "PLEN-7", repos: ["platform"], slug: "w" } });
}, 60_000);
afterAll(async () => {
  web?.kill("SIGTERM");
  await web?.exited;
  await d?.stop();
  env?.cleanup();
});

async function startWeb() {
  web = Bun.spawn(["bun", "run", "start"], {
    cwd: WEB,
    env: { ...process.env, PORT: WEB_PORT, JIN_HOME: env.home, JIN_WEB_DIST: WEB_DIST },
    stdout: "pipe",
    stderr: "pipe",
  });
  await until(() => fetch(WEB_ORIGIN).then((r) => r.status < 500).catch(() => false), 30_000, "web server");
}

test(
  "A17 the web app builds and the desk shows the daemon's feed",
  async () => {
    const build = Bun.spawnSync(["bun", "run", "build"], { cwd: WEB, env: { ...process.env, JIN_HOME: env.home, JIN_WEB_DIST: WEB_DIST }, stdout: "pipe", stderr: "pipe" });
    if (build.exitCode !== 0) throw new Error(`next build failed:\n${build.stderr.toString().slice(-3000)}${build.stdout.toString().slice(-3000)}`);
    built = true;
    await startWeb();
    const html = await (await fetch(`${WEB_ORIGIN}/desk`)).text();
    for (const title of ["Rate-limit tool router sessions", "Fix thermos webhook retries", "Dashboard shows stale connection state"]) {
      expect(html).toContain(title);
    }

    // A page under /m/<machine>/ talks to that machine; a plain one to this machine. The
    // stand-in "machine" is a pass-through to the same daemon on a port of its own.
    const relay = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => fetch(d.url + new URL(req.url).pathname + new URL(req.url).search, { method: req.method, headers: req.headers, body: req.body }) });
    try {
      mkdirSync(join(env.home, "machines"), { recursive: true });
      writeFileSync(join(env.home, "machines", "standin.json"), JSON.stringify({ id: "standin", host: "standin.invalid", label: "standin", remotePort: 7317, localPort: relay.port, token: d.token, createdAt: new Date().toISOString() }));
      const there = await (await fetch(`${WEB_ORIGIN}/m/standin/t/PLEN-7`)).text();
      const here = await (await fetch(`${WEB_ORIGIN}/t/PLEN-7`)).text();
      // Its live connections go through this web server's relay, to that machine (never to a daemon port).
      expect(there).toContain("/relay/standin");
      expect(here).toContain("/relay/local");
      expect(here).not.toContain("/relay/standin");
      expect(there + here).not.toContain(`ws://127.0.0.1:`);
    } finally {
      relay.stop(true);
    }
  },
  300_000,
);

test(
  "A18 a pending approval shows in the UI and can be approved from it",
  async () => {
    expect(built).toBe(true);
    expect(existsSync(CHROME)).toBe(true);
    const s = await d.json("/api/tasks/PLEN-7/sessions", {
      method: "POST",
      json: { prompt: scripted([{ tool: "Bash", input: { command: "git push origin HEAD" } }, { text: "pushed" }]) },
    });
    const approval = await until(async () => (await d.json<any[]>("/api/approvals?state=pending")).find((a) => a.sessionId === s.id), 10_000, "approval");

    const puppeteer = await import("puppeteer-core");
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.goto(WEB_ORIGIN, { waitUntil: "networkidle0" });
      const row = await page.waitForSelector(`[data-approval-id="${approval.id}"]`, { timeout: 15_000 });
      // Folded to its title; opened, it shows the exact command.
      expect(await row!.evaluate((el) => el.textContent)).toContain("Pushes to a remote");
      await (await row!.waitForSelector(".approval-toggle"))!.click();
      await row!.waitForSelector(".approval-command");
      expect(await row!.evaluate((el) => el.textContent)).toContain("git push origin HEAD");
      const button = await row!.waitForSelector('button[data-decision="approve"]');
      await button!.click();
      await until(async () => (await d.json<any[]>("/api/approvals")).find((a) => a.id === approval.id)?.state === "approved", 10_000, "approved");
      await until(async () => (await d.json(`/api/sessions/${s.id}`)).state === "idle", 10_000, "session idle");
    } finally {
      await browser.close();
    }
  },
  120_000,
);

test(
  "A17 the same task id on two machines: opening one after the other shows each machine's own tabs",
  async () => {
    expect(built).toBe(true);
    // A second machine with a task of the same id (its own daemon, reached directly).
    const env2 = setupEnv();
    const d2 = await startDaemon(env2);
    try {
      await d2.json("/api/workspaces/composio/tasks", { method: "POST", json: { id: "PLEN-7", repos: ["platform"], slug: "w" } });
      const here = await d.json<any>("/api/terminals", { method: "POST", json: { taskId: "PLEN-7", kind: "shell" } });
      const there = await d2.json<any>("/api/terminals", { method: "POST", json: { taskId: "PLEN-7", kind: "shell" } });
      await d.json(`/api/terminals/${here.id}`, { method: "PATCH", json: { title: "mac-tab" } });
      await d2.json(`/api/terminals/${there.id}`, { method: "PATCH", json: { title: "remote-tab" } });
      mkdirSync(join(env.home, "machines"), { recursive: true });
      writeFileSync(join(env.home, "machines", "second.json"), JSON.stringify({ id: "second", host: "second.invalid", label: "second", remotePort: 7317, localPort: d2.port, token: d2.token, createdAt: new Date().toISOString() }));

      const puppeteer = await import("puppeteer-core");
      const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
      try {
        const page = await browser.newPage();
        const failed: string[] = [];
        page.on("pageerror", (e) => failed.push(String(e)));
        await page.goto(`${WEB_ORIGIN}/t/PLEN-7`, { waitUntil: "networkidle0" });
        await page.waitForFunction(() => document.body.innerText.includes("mac-tab"), { timeout: 15_000 });
        // In the app, as a sidebar click would: a client-side navigation to the other machine's task.
        await page.evaluate(() => (window as any).next.router.push("/m/second/t/PLEN-7"));
        await page
          .waitForFunction(() => location.pathname === "/m/second/t/PLEN-7" && document.body.innerText.includes("remote-tab"), { timeout: 15_000 })
          .catch(async (e) => {
            const at = await page.evaluate(() => ({ path: location.pathname, here: document.body.innerText.includes("mac-tab"), there: document.body.innerText.includes("remote-tab"), text: document.body.innerText.slice(0, 300) }));
            throw new Error(`after navigating: ${JSON.stringify(at)}; errors ${JSON.stringify(failed)}; ${e}`);
          });
        await Bun.sleep(1500);
        const text = await page.evaluate(() => document.body.innerText);
        expect(text).toContain("remote-tab");
        expect(text).not.toContain("mac-tab");
        expect(text).not.toContain("React error");
        expect(failed).toEqual([]);
      } finally {
        await browser.close();
      }
    } finally {
      await d2.stop();
      env2.cleanup();
    }
  },
  120_000,
);

test(
  "A17 @mentions in a chat: the picker offers a task while typing, and a sent mention shows as a chip that opens it",
  async () => {
    expect(built).toBe(true);
    const puppeteer = await import("puppeteer-core");
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.goto(`${WEB_ORIGIN}/?chat=new`, { waitUntil: "networkidle0" });
      await page.click("textarea[aria-label=Message]");
      await page.keyboard.type("look at @PLEN", { delay: 30 });
      const option = await page.waitForSelector(".mention-option", { timeout: 15_000 });
      expect(await option!.evaluate((el) => el.textContent)).toContain("PLEN-7");
      await page.keyboard.press("Enter"); // takes the option, does not send
      expect(await page.$eval("textarea[aria-label=Message]", (el) => (el as HTMLTextAreaElement).value)).toBe("look at @PLEN-7 ");

      // Sent (here through the API): the mention resolves to the task and shows as a chip.
      const chat = await d.json<any>("/api/chats", { method: "POST", json: { kind: "jin", prompt: "what is left in @PLEN-7?" } });
      await page.goto(`${WEB_ORIGIN}/?chat=${chat.id}`, { waitUntil: "networkidle0" });
      const chip = await page.waitForSelector(".message.user .mention-chip a", { timeout: 15_000 });
      expect(await chip!.evaluate((el) => [el.textContent, el.getAttribute("href")])).toEqual(["PLEN-7", "/t/PLEN-7"]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

test(
  "S02 the web app answers only requests addressed to this machine (DNS rebinding gets nothing)",
  async () => {
    expect(built).toBe(true);
    const status = async (host: string, path = "/desk") => (await fetch(`${WEB_ORIGIN}${path}`, { headers: { host } })).status;
    expect(await status(`127.0.0.1:${WEB_PORT}`)).toBe(200);
    expect(await status(`localhost:${WEB_PORT}`)).toBe(200);
    expect(await status("evil.example")).toBe(421);
    expect(await status(`127.0.0.1.evil.example:${WEB_PORT}`)).toBe(421);
    expect(await status("evil.example", "/favicon.ico")).toBe(421);
  },
  60_000,
);

test(
  "S04 live connections go through the web server's relay: from jin's own pages, with a ticket, never to a daemon directly",
  async () => {
    expect(built).toBe(true);
    const chat = await d.json<{ id: string }>("/api/chats", { method: "POST", json: { kind: "jin", prompt: scripted([{ text: "through the relay" }]) } });
    await until(async () => (await d.json<{ state: string }>(`/api/sessions/${chat.id}`)).state === "idle", 15_000, "chat turn");
    const ticket = async () => (await d.json<{ ticket: string }>("/api/tickets", { method: "POST", json: { path: `/api/sessions/${chat.id}/stream` } })).ticket;
    const open = (t: string, headers: Record<string, string>) =>
      new Promise<string[]>((done) => {
        const texts: string[] = [];
        const ws = new WebSocket(`${WEB_ORIGIN.replace("http", "ws")}/relay/local/api/sessions/${chat.id}/stream?after=0&ticket=${t}`, { headers } as never);
        ws.onmessage = (m) => texts.push(String(m.data));
        ws.onerror = () => done(texts);
        ws.onclose = () => done(texts);
        setTimeout(() => (ws.close(), done(texts)), 2_000);
      });
    const own = { host: new URL(WEB_ORIGIN).host, origin: WEB_ORIGIN };
    // From jin's own page, with a fresh ticket: the chat's events, the same as from the daemon.
    expect((await open(await ticket(), own)).join("\n")).toContain("through the relay");
    // A page on another site, a name jin does not answer, a ticket already used or made up: nothing.
    expect(await open(await ticket(), { ...own, origin: "https://evil.example" })).toEqual([]);
    expect(await open(await ticket(), { host: "evil.example", origin: "http://evil.example" })).toEqual([]);
    expect(await open("made-up", own)).toEqual([]);
  },
  60_000,
);

test("S03 behind a signing-in proxy (JIN_WEB_EMAILS), only the listed exe.dev accounts get in, whatever host a request names", async () => {
  // The gate reads its settings when it loads: run it in a process of its own, with them set.
  const probe = `
    import { NextRequest } from "next/server";
    import { proxy } from "./src/proxy";
    const at = (host, email) => proxy(new NextRequest("http://x/desk", { headers: { host, ...(email ? { "x-exedev-email": email } : {}) } })).status;
    console.log(JSON.stringify([at("jinoa.exe.xyz", "You@Example.com"), at("jinoa.exe.xyz"), at("jinoa.exe.xyz", "other@example.com"), at("127.0.0.1"), at("evil.example", "you@example.com")]));
  `;
  const run = Bun.spawnSync(["bun", "-e", probe], { cwd: WEB, env: { ...process.env, JIN_WEB_HOSTS: "jinoa.exe.xyz", JIN_WEB_EMAILS: "you@example.com" }, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  // Signed in as you: through. No sign-in, another account, even loopback: refused. Another host: refused first.
  expect(JSON.parse(run.stdout.toString().trim().split("\n").at(-1)!)).toEqual([200, 403, 403, 403, 421]);
});

test(
  "S01 smoke in WebKit (the desktop window's engine): the pages load, the main flows work, nothing is wider than the window",
  async () => {
    expect(built).toBe(true);
    // Something to look at: a doc, and a reply in the task's agent room.
    const doc = await d.json<{ id: string }>("/api/docs", { method: "POST", json: { title: "Smoke spec", body: "# Smoke spec\n\nA line." } });
    await d.json("/api/tasks/PLEN-7/room/messages", { method: "POST", json: { text: `@reviewer ${scripted([{ text: "smoke reply" }])}` } });
    await until(async () => (await d.json<{ messages: { authorHandle: string | null }[] }>("/api/tasks/PLEN-7/room")).messages.some((m) => m.authorHandle === "reviewer"), 15_000, "the reviewer's reply");
    // And an agent at work, for the room's live turn: a command, then a long pause (stopped when the suite ends).
    await d.json("/api/tasks/PLEN-7/room/messages", { method: "POST", json: { text: `@designer ${scripted([{ tool: "Read", input: { file_path: "README.md" } }, { sleep: 240_000 }])}` } });
    // And one waiting for your approval (a push with a long command), for the room's approval row.
    await d.json("/api/tasks/PLEN-7/room/messages", { method: "POST", json: { text: `@engineer ${scripted([{ tool: "Bash", input: { command: "git push --force-with-lease=fix/a-very-long-branch-name-for-the-smoke-check:96c2e178ca5ce2b486ffc1f5fcfa74fa1e8331e1 origin fix/a-very-long-branch-name-for-the-smoke-check 2>&1 | tail -5" } }])}` } });

    const run = Bun.spawn(["node", join(REPO, "tests/smoke/webkit.mjs")], { cwd: REPO, env: { ...process.env, ORIGIN: WEB_ORIGIN, TASK: "PLEN-7", DOC: doc.id }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (code !== 0) throw new Error(`smoke checks failed:\n${out}\n${err}`);
    console.log(out.trim());
  },
  300_000,
);
