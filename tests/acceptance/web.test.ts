import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    // phone.example: jin as another device reaches it (S05), through the real server.
    env: { ...process.env, PORT: WEB_PORT, JIN_HOME: env.home, JIN_WEB_DIST: WEB_DIST, JIN_WEB_HOSTS: "phone.example" },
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

test("S05 jin opened from another device asks for your password and a code (TOTP); one code per step; a signed-in device approves the next; wrong passwords lock out only where they come from; one device signs out alone; loopback never asks", async () => {
  expect(built).toBe(true);
  // The gate and the sign-in read their settings and the sign-in file: run them in a process of their own, as the web server would.
  const probe = (script: string) => {
    const run = Bun.spawnSync(["bun", "-e", script], { cwd: WEB, env: { ...process.env, JIN_HOME: env.home, JIN_WEB_HOSTS: "phone.example" }, stdout: "pipe", stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return JSON.parse(run.stdout.toString().trim().split("\n").at(-1)!);
  };
  const at = `
    import { NextRequest } from "next/server";
    import { proxy } from "./src/proxy";
    const at = (host, path, init = {}) => { const r = proxy(new NextRequest("http://x" + path, { ...init, headers: { host, ...(init.headers ?? {}) } })); return [r.status, r.headers.get("location")]; };
  `;
  // Not set up: from another device, pages go to the sign-in, which itself loads; an action is refused. Loopback is as before.
  expect(probe(`${at} console.log(JSON.stringify([at("phone.example", "/desk"), at("phone.example", "/login"), at("phone.example", "/desk", { method: "POST", headers: { "next-action": "x" } }), at("127.0.0.1", "/desk")]))`)).toEqual([
    [307, "http://phone.example/login?next=%2Fdesk"],
    [200, null],
    [401, null],
    [200, null],
  ]);
  // On the home, opened only from other devices (Reach from web): no host stands for this machine's own user, so a tunnel that rewrites it to localhost gets nobody past the sign-in.
  // On localhost there it answers only what a page loads (healthz too); the claim page is at the public address, open before anyone signs in.
  const remoteOnly = Bun.spawnSync(["bun", "-e", `${at} console.log(JSON.stringify([at("phone.example", "/desk"), at("phone.example", "/healthz"), at("127.0.0.1", "/desk"), at("localhost:3917", "/desk"), at("localhost:51234", "/claim"), at("localhost:51234", "/_next/static/chunks/x.js"), at("phone.example", "/claim"), at("phone.example", "/api/claim/status", { method: "POST" })]))`], { cwd: WEB, env: { ...process.env, JIN_HOME: env.home, JIN_WEB_HOSTS: "phone.example", JIN_WEB_REMOTE_ONLY: "1" }, stdout: "pipe", stderr: "pipe" });
  expect(JSON.parse(remoteOnly.stdout.toString().trim().split("\n").at(-1)!)).toEqual([[307, "http://phone.example/login?next=%2Fdesk"], [200, null], [421, null], [421, null], [421, null], [200, null], [200, null], [200, null]]);
  // Through the real server (Next's own middleware), behind an https proxy: to the sign-in, on the address the browser used.
  const real = await fetch(`${WEB_ORIGIN}/desk`, { redirect: "manual", headers: { host: "phone.example", "x-forwarded-proto": "https" } });
  expect(real.status).toBe(307);
  expect(real.headers.get("location")).toBe("https://phone.example/login?next=%2Fdesk");
  expect((await fetch(`${WEB_ORIGIN}/login`, { headers: { host: "phone.example" } })).status).toBe(200);
  // Claimed through the real server's claim page, at the public address: a browser asks, jin on your Mac approves it (the same words), then it sets the password and the authenticator.
  const claim = (step: string, json: Record<string, unknown>) =>
    fetch(`${WEB_ORIGIN}/api/claim/${step}`, { method: "POST", headers: { host: "phone.example", "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1", "cf-connecting-ip": "203.0.113.5" }, body: JSON.stringify(json) });
  const signIn = (c: string, password = "correct horse battery", from = "203.0.113.1") =>
    fetch(`${WEB_ORIGIN}/api/login`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from, "x-jin-peer": "198.51.100.9" }, body: JSON.stringify({ password, code: c }) });
  expect((await claim("status", { token: "made-up" })).status).toBe(403);
  // Nothing to sign in with yet: the sign-in page sends you to claim it.
  expect((await fetch(`${WEB_ORIGIN}/login`, { redirect: "manual", headers: { host: "phone.example" } })).headers.get("location")).toContain("/claim");
  const asked0 = (await (await claim("ask", {})).json()) as { token: string; words: string };
  const { token } = asked0;
  expect(asked0.words).toMatch(/^[a-z]+ [a-z]+$/);
  expect(await (await claim("status", { token })).json()).toMatchObject({ state: "waiting", enrolled: false, hasPassword: false });
  expect((await claim("start", { token, password: "correct horse battery" })).status).toBe(403);
  const [waitingClaim] = (await d.json<{ claims: { id: string; device: string; source: string; words: string }[] }>("/api/login")).claims;
  expect(waitingClaim).toMatchObject({ device: "Safari on iPhone", source: "203.0.113.5", words: asked0.words });
  await d.json("/api/login/claim/decide", { method: "POST", json: { id: waitingClaim!.id, approve: true } });
  expect(await (await claim("status", { token })).json()).toMatchObject({ state: "approved" });
  expect((await claim("start", { token, password: "too short" })).status).toBe(400);
  const { secret, recovery } = (await (await claim("start", { token, password: "correct horse battery" })).json()) as { secret: string; recovery: string[] };
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  expect(recovery).toHaveLength(8);
  const code = () => probe(`import { totp } from "./src/lib/login"; console.log(JSON.stringify(totp(${JSON.stringify(secret)}, Math.floor(Date.now() / 30000))))`) as string;
  // Kept only once a code from the new authenticator confirms it: until then nobody signs in.
  expect((await signIn(code())).status).toBe(403);
  expect((await claim("finish", { token, code: code() === "000000" ? "111111" : "000000" })).status).toBe(401);
  expect((await claim("finish", { token, code: code() })).status).toBe(200);
  expect((await d.json<{ enrolled: boolean; hasPassword: boolean }>("/api/login")).hasPassword).toBe(true);
  // The claim is done.
  expect((await claim("status", { token })).status).toBe(403);
  await Bun.sleep(Math.max(0, 30_000 - (Date.now() % 30_000)) + 50); // the claim's code took this step
  // Signing in through the real route: the password and a code, then the cookie, HttpOnly, Secure, SameSite=Strict.
  expect((await signIn(code(), "wrong password here")).status).toBe(401);
  const good = code();
  const ok = await signIn(good);
  expect(ok.status).toBe(200);
  const cookie = ok.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/^jin_session=[\w-]+\.[\w-]+;/);
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(cookie).toContain(flag);
  const jar = cookie.split(";")[0]!;
  // With it, the device opens pages; the same code again is refused (one use per step).
  expect(probe(`${at} console.log(JSON.stringify(at("phone.example", "/desk", { headers: { cookie: ${JSON.stringify(jar)} } })))`)).toEqual([200, null]);
  expect((await signIn(good)).status).toBe(401);
  // Another device, now that one is signed in: the password and a code make a request, which a signed-in device approves. Both show the same words.
  const nextCode = probe(`import { totp } from "./src/lib/login"; console.log(JSON.stringify(totp(${JSON.stringify(secret)}, Math.floor(Date.now() / 30000) + 1)))`) as string;
  const asked = await signIn(nextCode, undefined, "203.0.113.2");
  expect(asked.status).toBe(202);
  const { waiting: words } = (await asked.json()) as { waiting: string };
  expect(words).toMatch(/^[a-z]+ [a-z]+$/);
  const waitJar = (asked.headers.get("set-cookie") ?? "").split(";")[0]!;
  expect(waitJar).toMatch(/^jin_waiting=[\w-]+\.[\w-]+$/);
  const web = (path: string, cookie: string, init: RequestInit = {}) => fetch(`${WEB_ORIGIN}${path}`, { redirect: "manual", ...init, headers: { host: "phone.example", "content-type": "application/json", cookie } });
  const state = async (cookie: string) => ((await (await web("/api/login/wait", cookie)).json()) as { state: string }).state;
  expect(await state(waitJar)).toBe("waiting");
  // Your Mac hears of it (the home keeps it for jin there; here, the test's log).
  const heard = (text: string) => until(() => existsSync(join(env.home, "notifications.log")) && readFileSync(join(env.home, "notifications.log"), "utf8").includes(text), 5000);
  await heard("Sign-in waiting for approval");
  // Only a signed-in device sees it and decides it: not the waiting one.
  expect((await web("/api/login/requests", waitJar)).status).toBe(307);
  const listed = (await (await web("/api/login/requests", jar)).json()) as { id: string; source: string; words: string }[];
  expect(listed).toEqual([expect.objectContaining({ source: "203.0.113.2", words })]);
  const approve = (cookie: string) => web(`/api/login/requests/${listed[0]!.id}`, cookie, { method: "POST", body: JSON.stringify({ approve: true }) });
  expect((await approve(waitJar)).status).toBe(401);
  expect((await approve(jar)).status).toBe(200);
  // Approved: the waiting device gets its session (and the request goes); it opens pages.
  const done = await web("/api/login/wait", waitJar);
  expect(((await done.json()) as { state: string }).state).toBe("approved");
  const [session, cleared] = done.headers.getSetCookie();
  expect(session).toMatch(/^jin_session=[\w-]+\.[\w-]+;.*HttpOnly/);
  expect(cleared).toMatch(/^jin_waiting=;/);
  expect(probe(`${at} console.log(JSON.stringify(at("phone.example", "/desk", { headers: { cookie: ${JSON.stringify(session!.split(";")[0])} } })))`)).toEqual([200, null]);
  expect(await state(waitJar)).toBe("gone");
  expect((await approve(jar)).status).toBe(409);
  // A recovery code works once, with the password (and needs no approval: for when no signed-in device is at hand).
  expect((await signIn(recovery[0]!, "wrong password here")).status).toBe(401);
  expect((await signIn(recovery[1]!)).status).toBe(200);
  await heard("Signed in with a recovery code");
  expect((await signIn(recovery[1]!)).status).toBe(401);
  // Someone guessing passwords locks out only where they guess from; you sign in from elsewhere.
  // (The web server's own record of the connection is what counts: a client's x-jin-peer is replaced, and the connection is loopback here, so the visitor Cloudflare reports is used.)
  for (let i = 0; i < 4; i++) expect((await signIn(code(), "guessing", "192.0.2.66")).status).toBe(401);
  expect((await signIn(code(), "guessing", "192.0.2.66")).status).toBe(429);
  expect((await signIn(recovery[2]!, undefined, "192.0.2.66")).status).toBe(429);
  expect((await signIn(recovery[2]!)).status).toBe(200);
  // Wrong codes with the right password (only someone who has it): those lock every device.
  for (let i = 0; i < 2; i++) expect((await signIn("000000")).status).toBe(401);
  for (let i = 0; i < 2; i++) expect((await signIn("000000", undefined, "203.0.113.7")).status).toBe(401);
  expect((await signIn("000000", undefined, "203.0.113.8")).status).toBe(429);
  expect((await signIn(recovery[3]!, undefined, "203.0.113.9")).status).toBe(429);
  // One device signed out: its cookie is no good, the others' still are.
  const status = await d.json<{ devices: { id: string }[] }>("/api/login");
  expect(status.devices).toHaveLength(4);
  const mine = jar.split("=")[1]!.slice(0, 6);
  await d.json(`/api/login/sessions/${mine}`, { method: "DELETE" });
  expect((await d.json<{ devices: { id: string }[] }>("/api/login")).devices.map((x) => x.id)).not.toContain(mine);
  expect(probe(`${at} console.log(JSON.stringify(at("phone.example", "/desk", { headers: { cookie: ${JSON.stringify(jar)} } })))`)).toEqual([307, "http://phone.example/login?next=%2Fdesk"]);
  // Signing every device out, and a new password, sign the rest out.
  await d.json("/api/login/sign-out-everywhere", { method: "POST" });
  expect((await d.json<{ devices: unknown[] }>("/api/login")).devices).toEqual([]);
  await d.api("/api/login", { method: "DELETE" });
});

test("S03 behind a signing-in proxy (JIN_WEB_EMAILS), only the listed exe.dev accounts get in, whatever host a request names", async () => {
  // The gate reads its settings when it loads: run it in a process of its own, with them set.
  const probe = `
    import { NextRequest } from "next/server";
    import { proxy } from "./src/proxy";
    const at = (host, email) => proxy(new NextRequest("http://x/desk", { headers: { host, ...(email ? { "x-exedev-email": email } : {}) } })).status;
    console.log(JSON.stringify([at("jinoa.exe.xyz", "You@Example.com"), at("jinoa.exe.xyz"), at("jinoa.exe.xyz", "other@example.com"), at("127.0.0.1"), at("evil.example", "you@example.com")]));
  `;
  const run = Bun.spawnSync(["bun", "-e", probe], { cwd: WEB, env: { ...process.env, JIN_HOME: env.home, JIN_WEB_HOSTS: "jinoa.exe.xyz", JIN_WEB_EMAILS: "you@example.com" }, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  // Signed in to exe.dev as you: through the gate, to jin's own sign-in (S05). No exe.dev sign-in, another account, even loopback: refused. Another host: refused first.
  expect(JSON.parse(run.stdout.toString().trim().split("\n").at(-1)!)).toEqual([307, 403, 403, 403, 421]);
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
