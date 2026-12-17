#!/usr/bin/env bash
# jin's web app on a machine, to open jin from a phone or another computer (docs/security.md 8c).
# Builds the web app here (self-contained: its own node_modules), copies it to the machine and runs
# it there as a user service, beside the machine's daemon, which it talks to as jin's own web
# server does. Re-run it after updating jin on the machine, so the pages match its daemon.
#
#   scripts/web-on-machine.sh <ssh-host> --host <name> [--port 3917]
#       For a name of yours (jin.example.com), on the machine's loopback only: what reaches it is
#       a tunnel or a reverse proxy on the machine, which brings the https. On localhost it
#       answers nothing but healthz. The sign-in is claimed at that name (/claim) and approved
#       from your Mac. jin runs this itself for its home: Machines → the home → Reach from web.
#
#   scripts/web-on-machine.sh <ssh-host> --host <vm>.exe.xyz --email <you@example.com> [--port 8000]
#       Behind exe.dev's private HTTP proxy, which signs people in: it listens on the VM's network
#       interface, where that proxy is, and every request must carry its X-ExeDev-Email for one
#       of these addresses (comma-separated). Only for that proxy.
#
# --host   the only name the web server answers: not localhost either, so whatever is in front
#          cannot pass for this machine's own user and skip jin's sign-in.
# --home, --daemon   jin's folder in the machine's home directory and its daemon's service, when
#          they are not .jin and jin-daemon (a development copy's).
# JIN_SSH  the ssh command to use, with its options (default: ssh).
set -euo pipefail

ssh_host="" name="" email="" port="" home=".jin" daemon="jin-daemon"
while (($#)); do
  case "$1" in
    --host) name="$2"; shift 2 ;;
    --email) email="$2"; shift 2 ;;
    --port) port="$2"; shift 2 ;;
    --home) home="$2"; shift 2 ;;
    --daemon) daemon="$2"; shift 2 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) ssh_host="$1"; shift ;;
  esac
done
[[ -n "$ssh_host" && -n "$name" ]] || { sed -n 2,24p "$0" >&2; exit 2; }
if [[ -n "$email" ]]; then listen=0.0.0.0 port="${port:-8000}"; else listen=127.0.0.1 port="${port:-3917}"; fi
# These become words of a command on the machine.
plain() { [[ "$2" =~ ^[A-Za-z0-9@._,+-]*$ ]] || { echo "$1 is not plain: $2" >&2; exit 2; }; }
plain --host "$name"; plain --email "$email"; plain --port "$port"; plain --home "$home"; plain --daemon "$daemon"
read -ra ssh <<<"${JIN_SSH:-ssh}"

root="$(cd "$(dirname "$0")/.." && pwd)"
web="$root/apps/web"
dist=".next-standalone"
step() { printf '==> %s\n' "$*"; }

step "building the web app"
(cd "$web" && rm -rf "$dist" && JIN_WEB_STANDALONE=1 JIN_WEB_DIST="$dist" NODE_ENV=production bunx next build >/dev/null)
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
COPYFILE_DISABLE=1 tar -c -C "$out" . | "${ssh[@]}" "$ssh_host" "rm -rf ~/$home/web.new && mkdir -p ~/$home/web.new && tar -x -C ~/$home/web.new 2>/dev/null"

step "starting it on $listen:$port"
"${ssh[@]}" "$ssh_host" "NAME=$name EMAIL=$email PORT=$port LISTEN=$listen H=$home DAEMON=$daemon bash -s" <<'REMOTE'
set -euo pipefail
[ -n "${XDG_RUNTIME_DIR:-}" ] || export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user show-environment >/dev/null 2>&1 || { echo "this machine has no systemd user services, which keep the web app running" >&2; exit 1; }
service="${DAEMON%-daemon}-web"
unit="$HOME/.config/systemd/user/$service.service"
mkdir -p "$(dirname "$unit")"
cat >"$unit" <<UNIT
[Unit]
Description=jin web app, for $NAME
After=$DAEMON.service

[Service]
ExecStart=$(command -v bun || echo "$HOME/.bun/bin/bun") $HOME/$H/web/apps/web/server.ts
WorkingDirectory=$HOME/$H/web/apps/web
Environment=NODE_ENV=production
Environment=PORT=$PORT
Environment=HOSTNAME=$LISTEN
Environment=JIN_HOME=$HOME/$H
Environment=JIN_WEB_HOSTS=$NAME
Environment=JIN_WEB_REMOTE_ONLY=1
${EMAIL:+Environment=JIN_WEB_EMAILS=$EMAIL}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT
systemctl --user stop "$service" 2>/dev/null || true
# Something else already answers there (curl's 7: nothing does).
taken=0; curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/" || taken=$?
[ "$taken" = 7 ] || { systemctl --user disable "$service" >/dev/null 2>&1 || true; echo "port $PORT on this machine is already used by something else: stop it there, then try again" >&2; exit 1; }
rm -rf "$HOME/$H/web" && mv "$HOME/$H/web.new" "$HOME/$H/web"
systemctl --user daemon-reload
systemctl --user enable "$service" >/dev/null 2>&1
systemctl --user start "$service"
# Up once it answers as itself, to its own name.
for _ in $(seq 1 40); do
  sleep 0.5
  if [ "$(curl -s -m 3 -H "Host: $NAME" ${EMAIL:+-H "X-ExeDev-Email: ${EMAIL%%,*}"} "http://127.0.0.1:$PORT/healthz")" = ok ] && systemctl --user is-active "$service" >/dev/null; then exit 0; fi
done
echo "the web app did not start:" >&2
journalctl --user -u "$service" -n 8 --no-pager -o cat >&2 || true
systemctl --user disable --now "$service" >/dev/null 2>&1 || true
exit 1
REMOTE
step "jin's web app answers on $ssh_host at $listen:$port, for https://$name"
