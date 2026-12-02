#!/usr/bin/env bash
# jin's web app on a machine, to open it from a phone or another computer through a proxy that
# signs people in (exe.dev's private HTTP proxy; docs/security.md 8c). Builds the web app here
# (self-contained: its own node_modules), copies it to the machine and runs it there as the user
# service jin-web, beside the machine's daemon, which it talks to as jin's own web server does.
#
#   scripts/web-on-machine.sh <ssh-host> --host <name> --email <you@example.com> [--port 8000]
#
# --host   the name the proxy serves (jinoa.exe.xyz): the only name the web server answers.
# --email  who may use it: every request must carry the proxy's X-ExeDev-Email for this address
#          (more than one: comma-separated). Without a signing-in proxy in front, do not use this.
# Re-run after updating jin on the machine, so the pages match its daemon.
set -euo pipefail

ssh_host="" name="" email="" port=8000
while (($#)); do
  case "$1" in
    --host) name="$2"; shift 2 ;;
    --email) email="$2"; shift 2 ;;
    --port) port="$2"; shift 2 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) ssh_host="$1"; shift ;;
  esac
done
[[ -n "$ssh_host" && -n "$name" && -n "$email" ]] || { sed -n 2,13p "$0" >&2; exit 2; }

root="$(cd "$(dirname "$0")/.." && pwd)"
web="$root/apps/web"
dist=".next-standalone"
step() { printf '\033[1m==> %s\033[0m\n' "$*"; }

step "web app (self-contained build)"
(cd "$web" && rm -rf "$dist" && JIN_WEB_STANDALONE=1 JIN_WEB_DIST="$dist" bunx next build >/dev/null)
out="$web/$dist/standalone"
app="$out/apps/web"
# The standalone server leaves the static files and public/ to whoever deploys it; jin's own
# server (server.ts: Next plus the relay for live connections) and its gate go beside it.
cp -R "$web/$dist/static" "$app/$dist/static"
cp -R "$web/public" "$app/public"
cp "$web/server.ts" "$app/server.ts"
for f in src/gate.ts src/lib/login.ts; do mkdir -p "$app/$(dirname "$f")" && cp "$web/$f" "$app/$f"; done
# Everything server.ts loads must be in the build: it fails here, not on the machine.
(cd "$app" && bun build server.ts --target=bun --external next --outfile=/dev/null >/dev/null) || { echo "server.ts cannot load in the build" >&2; exit 1; }

step "copying it to $ssh_host"
ssh "$ssh_host" 'mkdir -p ~/.jin/web'
rsync -a --delete "$out/" "$ssh_host:.jin/web/"

step "the jin-web service on port $port"
ssh "$ssh_host" NAME="$name" EMAIL="$email" PORT="$port" 'bash -s' <<'REMOTE'
set -euo pipefail
unit="$HOME/.config/systemd/user/jin-web.service"
mkdir -p "$(dirname "$unit")"
cat >"$unit" <<UNIT
[Unit]
Description=jin web app (behind a signing-in proxy)
After=jin-daemon.service

[Service]
ExecStart=$HOME/.bun/bin/bun $HOME/.jin/web/apps/web/server.ts
WorkingDirectory=$HOME/.jin/web/apps/web
Environment=NODE_ENV=production
Environment=PORT=$PORT
Environment=HOSTNAME=0.0.0.0
Environment=JIN_HOME=$HOME/.jin
Environment=JIN_WEB_HOSTS=$NAME
Environment=JIN_WEB_EMAILS=$EMAIL
Restart=on-failure

[Install]
WantedBy=default.target
UNIT
# The daemon accepts the page's origin too (the relay sends none; this keeps older pages working).
config="$HOME/.jin/config.yaml"
if ! grep -q "https://$NAME" "$config"; then
  sed -i "s#^webOrigins: \[\(.*\)\]#webOrigins: [\1, https://$NAME]#" "$config"
  systemctl --user restart jin-daemon
fi
systemctl --user daemon-reload
systemctl --user enable --now jin-web >/dev/null 2>&1
systemctl --user restart jin-web
sleep 3
systemctl --user is-active jin-web
REMOTE
step "jin's web app runs on $ssh_host:$port, for https://$name (signed in to exe.dev as $email)"
