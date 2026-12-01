/**
 * A live connection's URL: the relay path the server gave (daemonWsBase, "/relay/<machine>") on the
 * page's own host, wss on an https page. A full ws:// base (an older server) is used as it is.
 */
export function wsUrl(base: string, path: string): string {
  if (!base.startsWith("/")) return `${base}${path}`;
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${base}${path}`;
}
