/**
 * jin's web server: Next for the pages and server actions, and a relay for the live connections
 * (terminals, chat streams), so a browser never connects to a daemon itself.
 *
 * A browser opens wss://<this server>/relay/<machine>/api/... (machine: "local", or one this jin
 * set up, reached through its SSH tunnel as the pages are). The relay answers it only as the pages
 * are answered (src/gate.ts: the host it names, the exe.dev sign-in when one is required), only
 * from a page of this same host (a page elsewhere opening a socket here is refused), and pipes it
 * to that daemon's loopback port. The daemon still wants the socket's one-time ticket, which only
 * this server's own actions get. Nothing else reaches a daemon: no SSH, no daemon port, over HTTP.
 *
 *   bun server.ts [-p 3917] [-H 127.0.0.1] [--dev [--webpack]]
 *
 * It runs from the repo (next.config.ts) and from a self-contained build (scripts/web-on-machine.sh,
 * which carries Next's config in the build).
 */
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import next from "next";
import { hostOf, isLoopback, PEER, refusal } from "./src/gate";
import { signedIn } from "./src/lib/login";

const argv = process.argv.slice(2);
const flag = (...names: string[]) => {
  const i = argv.findIndex((a) => names.includes(a));
  return i >= 0 ? argv[i + 1] : undefined;
};
const dev = argv.includes("--dev");
const hostname = flag("-H", "--hostname") ?? process.env.HOSTNAME ?? "127.0.0.1";
const port = Number(flag("-p", "--port") ?? process.env.PORT ?? 3917);
const dir = dirname(fileURLToPath(import.meta.url));
const jinHome = process.env.JIN_HOME ?? join(homedir(), ".jin");

// A self-contained build has no next.config.ts: its config is in the build.
let conf: Record<string, unknown> | undefined;
if (!existsSync(join(dir, "next.config.ts"))) {
  for (const d of [process.env.JIN_WEB_DIST, ".next-standalone", ".next"].filter(Boolean) as string[]) {
    const f = join(dir, d, "required-server-files.json");
    if (!existsSync(f)) continue;
    conf = (JSON.parse(readFileSync(f, "utf8")) as { config: Record<string, unknown> }).config;
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(conf);
    break;
  }
}

// --webpack: the dev server builds with webpack, as `next dev --webpack` does.
const app = next({ dev, dir, hostname, port, ...(argv.includes("--webpack") ? { webpack: true } : {}), ...(conf ? { conf } : {}) } as Parameters<typeof next>[0]);
const handle = app.getRequestHandler();
await app.prepare();
// The dev server's own sockets (its hot reload) stay Next's.
const nextUpgrade = dev && typeof (app as { getUpgradeHandler?: unknown }).getUpgradeHandler === "function" ? (app as unknown as { getUpgradeHandler(): (req: IncomingMessage, socket: Socket, head: Buffer) => void }).getUpgradeHandler() : null;

/** Where a machine's daemon answers on this machine's loopback: this one's, or another's tunnel (null: not reachable). */
function daemonAt(machine: string): { host: string; port: number } | null {
  try {
    if (machine === "local") {
      const d = JSON.parse(readFileSync(join(jinHome, "daemon.json"), "utf8")) as { host?: string; port: number };
      return { host: d.host ?? "127.0.0.1", port: d.port };
    }
    if (!/^[a-z0-9-]+$/.test(machine)) return null;
    const m = JSON.parse(readFileSync(join(jinHome, "machines", `${machine}.json`), "utf8")) as { localPort: number | null };
    return m.localPort ? { host: "127.0.0.1", port: m.localPort } : null;
  } catch {
    return null;
  }
}

const refuse = (socket: Socket, status: string, text: string) => socket.end(`HTTP/1.1 ${status}\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
// What the relay keeps to itself: who the browser is to this server (its cookies, the proxy's sign-in) and where it came from.
const DROP = new Set([PEER, "host", "origin", "cookie", "x-exedev-email", "x-exedev-userid", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]);

// Where each request came from, as only this server knows it (src/gate.ts: clientOf); a client's own header of that name is dropped.
const server = createServer((req, res) => {
  req.headers[PEER] = req.socket.remoteAddress ?? "";
  void handle(req, res);
});
server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
  const url = new URL(req.url ?? "/", "http://relay");
  const m = /^\/relay\/([a-z0-9-]+)(\/api\/[^?]*)$/.exec(url.pathname);
  if (!m) return nextUpgrade ? nextUpgrade(req, socket, head) : refuse(socket, "404 Not Found", "no such socket");
  const host = one(req.headers.host);
  const no = refusal(host, one(req.headers["x-exedev-email"]));
  if (no) return refuse(socket, no.status === 421 ? "421 Misdirected Request" : "403 Forbidden", no.text);
  // From another device, only a signed-in one (the same sign-in as the pages).
  if (!isLoopback(host) && !signedIn(one(req.headers.cookie))) return refuse(socket, "401 Unauthorized", "sign in first");
  // A page on another site opening a socket here (cross-site WebSocket hijacking): its origin names that site.
  const origin = one(req.headers.origin);
  let from: string | null = null;
  try {
    from = origin ? hostOf(new URL(origin).host) : null;
  } catch {
    from = null;
  }
  if (!from || from !== hostOf(host)) return refuse(socket, "403 Forbidden", "a live connection is answered only from jin's own pages");
  const target = daemonAt(m[1]!);
  if (!target) return refuse(socket, "502 Bad Gateway", `${m[1]} is not reachable from here`);
  const up = connect(target.port, target.host, () => {
    const headers = Object.entries(req.headers).filter(([k]) => !DROP.has(k.toLowerCase()));
    up.write([`GET ${m[2]}${url.search} HTTP/1.1`, `host: ${target.host}:${target.port}`, ...headers.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`), "", ""].join("\r\n"));
    if (head?.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  up.on("error", () => (socket.writable ? refuse(socket, "502 Bad Gateway", `${m[1]}'s daemon did not answer`) : socket.destroy()));
  socket.on("error", () => up.destroy());
  up.on("close", () => socket.destroy());
  socket.on("close", () => up.destroy());
});
server.listen(port, hostname, () => console.log(`jin web on http://${hostname}:${port}${dev ? " (dev)" : ""}`));
