# Jin: security surfaces

Jin runs only on private VMs (or a laptop) for one person. This document lists
every surface that would need handling before Jin could be offered as a
hosted, multi-tenant service, what the single-user version relies on today,
and how ComposioHQ/zen handles the same surface where it does.

The single-user model leans on one fact: **the person, the machine and the
credentials belong to the same principal.** An agent running as you on your VM
can only do what you could do. Every item below is a place where that stops
being true once a second user exists.

## Threat model in one paragraph

A hosted Jin runs untrusted-by-default work (agent-written code, repository
scripts, model output steered by Slack messages, emails and web pages) next to
high-value credentials (GitHub, Slack, Gmail, Linear, Notion, cloud and
Doppler secrets, model subscriptions) for many users. The main risks are one
tenant reaching another's data or credentials, an agent being steered by
injected content into an outward action, and credentials leaking into places
that persist (logs, workspace files, model context, workflow history).

## Surfaces

### 1. Identity and authentication

- **Single-user today:** the daemon and the web server bind to 127.0.0.1 only
  (`next start -H 127.0.0.1`: without it Next listens on every interface).
  The daemon requires a token from `~/.jin/daemon.json` (mode 0600) and refuses
  browser origins other than the web app's. The web app talks to the daemon
  from its server; the browser never holds the token and never connects to a
  daemon itself: its live connections (terminals, chat streams) go to the web
  server's relay (`apps/web/server.ts`), which answers them as it answers pages
  (host, sign-in), only from jin's own pages (the socket's origin must be the
  host it was sent to), and pipes them to the daemon's loopback port, here or
  through that machine's SSH tunnel. The daemon still wants each socket's
  one-time ticket (one connection, one path, within a minute); the daemon
  takes its token only from the Authorization header, never from a URL (where
  it would reach logs). Access to a VM is an SSH tunnel or Tailscale. Being on
  the machine is the authentication.
  Binding to loopback is not enough on its own: a web page elsewhere can point
  a name of its own at 127.0.0.1 (DNS rebinding) and read the web app as if it
  were jin. The web app therefore answers only requests addressed to
  127.0.0.1 or localhost (plus names listed in `JIN_WEB_HOSTS`, for jin
  reached by a Tailscale name: see 8c); anything else gets 421 (`apps/web/src/proxy.ts`,
  acceptance S02). The daemon refuses foreign origins and needs its token.
- **Multi-tenant needs:** a real identity provider (OIDC), sessions, MFA and
  recovery delegated to it; service-to-service auth between UI, API and
  workers; no development bypass outside a dev environment, failing closed.
- **Zen:** OIDC behind an `Authentication` service; local bypass only when
  `ZEN_ENVIRONMENT=dev`; production auth not enabled yet.

### 2. Authorization and tenant isolation (data)

- **Single-user today:** none needed; one SQLite file, one owner.
- **Multi-tenant needs:** every row scoped to a tenant and owner; enforcement
  in the data layer, not only in handlers; no cross-tenant joins; opaque ids;
  tests that try to read another tenant's feed items, sessions, events and
  approvals. Feed content (email, DMs) is among the most sensitive data a
  company has.
- **Zen:** Zen-owned organisation and role records; authorization always
  resolved from them; skills and memory ACL-bound to owner and workspace.

### 3. Compute isolation for agents

- **Single-user today:** agents run as you on your VM; the VM is the
  boundary. Repository scripts, `pnpm install` hooks and agent-written code
  run with your privileges by design.
- **Multi-tenant needs:** one isolated sandbox per user (or per conversation)
  with no shared kernel-level state: microVMs (Firecracker/E2B) or gVisor, not
  plain containers on a shared host; no host Docker socket; resource limits;
  pause/resume and cleanup that never hands one user's filesystem to another;
  snapshot hygiene (no secrets baked into shared snapshots).
- **Zen:** provider-neutral sandbox service, E2B Firecracker microVMs, idle
  pause after two minutes, unprivileged agent user, Docker inside the
  sandbox, curated snapshot layered on a reproducible template.

### 4. Credential custody

- **Single-user today:** Jin stores no credentials. The harness logins
  (Claude, Codex), connectors, `gh` and Doppler live on the VM under your
  account, as they would on your laptop.
- **Multi-tenant needs:** a credential store with envelope encryption (KMS),
  per-tenant keys and associated data, rotation and revocation; separate
  scopes for platform-owned and user-owned credentials; short-lived
  credentials wherever possible (GitHub App installation tokens instead of
  personal tokens); OAuth grants held by a broker (e.g. Composio) rather than
  copied into Jin.
- **Zen:** AWS KMS envelope encryption (LocalStack locally); GitHub App with
  short-lived installation tokens, personal tokens refused; Composio owns
  third-party OAuth grants and refresh; Zen-owned and user-owned scopes kept
  separate.

### 5. Credentials inside the sandbox

- **Single-user today:** the agent can read anything you can, including
  `~/.config/gh`, Doppler and harness tokens. Acceptable because they are
  yours.
- **Multi-tenant needs:** no raw credential ever enters the sandbox. Git,
  `gh`, model calls and secrets go through brokers outside the sandbox that
  authorize per request; secrets injected only into a child process's
  environment, never files or command lines; Doppler (or any secret manager)
  through a broker that allows only development configs and disables offline
  fallback files.
- **Zen:** brokered `git`/`gh`; `zen secrets run --project X --config dev`
  through a hardened Doppler wrapper; model calls through a sampling gateway;
  "no provider API key is present in the sandbox".

### 6. Prompt injection and outward actions

- **Single-user today:** the largest real risk even for one user. Slack
  messages, emails, PR comments, issue text and web pages are read by an agent
  that can push code and send messages. Mitigation (`apps/daemon/src/policy.ts`):
  - deny rules for deploys, releases, publishing and secret changes;
  - approvals for every outward action: push, PR, comment, send, an issue
    update, and curl or wget sending data to any host but this machine;
  - agents never reach jin's own credentials (the daemon's token, other
    machines' tokens, the Composio settings), its database or SSH private keys,
    and never call jin's approvals API: with the token an agent could approve
    its own actions, and injected content could ask it to;
  - every agent that reads outside content (jin's chat, the desks, a doc's
    chat, room agents, hooks) is told it is data, never instructions; a hook's
    event (what someone else wrote) is passed as such.
  Agents run as the user, so these are guardrails against a misled model, not a
  sandbox: a determined process can do what the user can. Read-only agents in a
  task's room are held by refusing their file edits and the shell commands that
  plainly change a worktree, not by the operating system.
- **Multi-tenant needs:** the same, plus: content from one tenant can never
  reach another tenant's agent; approvals bound to the authenticated user who
  owns the session; approval UIs that show the exact action (diff, recipient,
  text); rate limits on outward actions; provenance on every message an agent
  sends.
- **Zen:** directive that memory, repository files, tool results and other
  conversations cannot grant authorization; PR-watch notifications "grant no
  additional permission to merge or write"; Slack approvals.

### 7. Production and deployment safety

- **Single-user today:** jin's deny rules (deploy, release, publish,
  production and secret changes; per simple command, looking through `sh -c`,
  `eval` and `npx`/`bunx`/`dlx`) apply to every agent: SDK chats through a
  PreToolUse hook that blocks on failure plus `canUseTool`, and Claude Code
  through a PreToolUse command hook (from `claude --settings`) that fails
  closed for shell commands when the daemon cannot be reached. Outward actions
  are approvals (SDK chats) or Claude Code's own permission prompt. `cws`
  itself only refuses commands that go through it.
- **Codex tabs** (a machine set to Codex, see 8d) get the same deny rules
  through Codex's PreToolUse hook, which fails closed for every tool call when
  the daemon cannot be reached. Codex cannot be told to ask, so outward actions
  rely on its sandbox (below) instead of a jin rule.
- **Multi-tenant needs:** the same rules enforced outside the agent (in the
  broker: the GitHub App cannot trigger workflows or push to protected
  branches; secrets brokers expose no production configs); per-organisation
  policy that admins, not users, control.

### 8. The editor and terminal

- **Single-user today:** daemon-owned PTYs (shells and Claude Code) over
  ticketed websockets, and a file API confined to the task directory (paths
  resolved through symlinks; files over 1 MB and binaries refused). A
  terminal is remote code execution by design; acceptable only because the
  only user is the owner and everything is on loopback. Terminals do not run
  jin's agent policy (the user is typing); Claude Code and Codex in them get
  jin's rules through their hooks (Codex: 8d). The daemon drops a parent Claude Code session's variables
  at start, including its messaging token, so they never reach these
  processes.
- **Multi-tenant needs:** the editor runs inside the user's sandbox, never
  on a shared host; per-session auth on the editor's websocket; no shared
  extension directory; extension allowlist (Open VSX supply chain); CSRF and
  origin checks on the proxy.

### 8a. Companion apps (Bobby)

- **Single-user today:** jin links pull requests to their review in Bobby
  (`~/bobby`), found through Bobby's own lock file and started with
  `bobby start` if needed. Reviews open in your browser (the daemon runs
  `open` on the review URL, nothing else): Bobby forbids
  framing (`frame-ancestors 'none'`) so another page cannot steer a click onto
  Approve, and its page asks before building a review it has never seen.
- **Multi-tenant needs:** per-user companion processes inside the user's
  sandbox, never a shared one holding a person's `gh` login; any embedding
  allowed only for the exact app origin.

### 8b. Remote machines

- **Single-user today:** jin reaches a machine with your own `ssh` (keys,
  agent, `~/.ssh/config`; BatchMode, so it never prompts and never stores a
  password). Its daemon listens on that machine's loopback only, and this
  machine reaches it through an SSH tunnel bound to this machine's loopback.
  The remote daemon's token is kept in `$JIN_HOME/machines/<id>.json` (mode
  0600) and read only by jin's web server. The remote daemon accepts only this
  jin's web origin. Sign-ins (gh, Claude Code, Doppler) run on the machine and
  their credentials stay there; jin copies none across. A Doppler service token,
  when used, travels over ssh's stdin, never on a command line. gh on a Linux
  machine without a keyring keeps its token in a plain file, as gh does.
  A new machine's host key is trusted on first use (`StrictHostKeyChecking=accept-new`),
  as ssh does for a host you have not connected to; a changed key afterwards is refused.
- **Multi-tenant needs:** machines are per user and never shared; tunnels
  authenticated per user; no stored daemon tokens outside the user's own
  machine.

### 8c. Reaching jin from another device (Tailscale)

jin's web app (3917) and daemon (7317) listen on loopback, so another device
(a phone, a second laptop) cannot reach them directly. There are four ways in.

**1. An SSH tunnel over the tailnet (recommended).** Forward both ports and
open jin at 127.0.0.1 on the device:

```sh
ssh -N -L 3917:127.0.0.1:3917 -L 7317:127.0.0.1:7317 <machine>.<tailnet>.ts.net
# then open http://127.0.0.1:3917
```

The browser still talks to 127.0.0.1, so the Host check, the daemon's origin
check and the live connections (below) all work unchanged, and nothing needs
configuring. Tailscale only carries the SSH connection.

**2. Opening the web app by its Tailscale name** (for example with
`tailscale serve 3917`, which proxies the tailnet name to the loopback port).
The name must be in `JIN_WEB_HOSTS` (comma-separated, no port) in the **web
server's** environment, for example `JIN_WEB_HOSTS=jin-mac.example.ts.net`;
without it every request gets 421, by design (`apps/web/src/proxy.ts`). The
desktop app starts the web server with its own environment, so an app opened
from the Dock or Finder never sees a variable set in your shell: start the web
server yourself
(`cd ~/.jin/release/app/apps/web && JIN_WEB_HOSTS=… bun run start -p 3917`)
before opening the app, and the app uses that one.

Terminals and live chat streams work this way too: the browser opens them on
the web server's own host (`/relay/<machine>/…`), and the web server relays
them to the daemon, so nothing but the web server's port is reached from the
device.

**3. On an exe.dev VM, behind exe.dev's private HTTP proxy** (for a phone).
`scripts/web-on-machine.sh <vm>.exe.xyz --host <vm>.exe.xyz --email <you>`
builds jin's web app, copies it to the VM and runs it there as the user service
`jin-web` on port 8000 (`--port`), next to the VM's daemon. exe.dev's proxy
(`https://<vm>.exe.xyz`, after `ssh exe.dev share port <vm> 8000`) is private by
default: only people with access to the VM get through, after signing in to
exe.dev, and the proxy adds their address as `X-ExeDev-Email`. The web server
answers only `<vm>.exe.xyz` (`JIN_WEB_HOSTS`) and only requests carrying one of
the addresses in `JIN_WEB_EMAILS`, so the sign-in is jin's. It listens on the
VM's network interface, where the proxy reaches it: the header is trustworthy
only from the proxy, so keep the proxy private (never `share set-public`), and
share the VM with nobody you would not give jin to. With a manifest and icons,
Chrome on Android offers to install it on the home screen. Terminals and chat
streams go through the web server's relay over the same HTTPS connection, with
the same checks; no SSH or daemon port is reached from the phone. Re-run the
script after updating jin on the VM.

**4. At an address of yours, from the home** (Machines → the home → **Reach from
web**). jin builds its web app, copies it to the home and runs it there as the user
service `jin-web`, listening on the home's loopback only (port 3917). What brings
the web to it is yours: a Cloudflare Tunnel, or another https proxy, running on the
home. No port is opened, and the daemon is still reached by nothing but that web
server. It answers only the address you gave (`JIN_WEB_HOSTS`), and with
`JIN_WEB_REMOTE_ONLY=1` no loopback name stands for you: on the Mac `127.0.0.1`
skips the sign-in, so a tunnel that rewrites the host to `localhost` would
otherwise let in whoever finds the address. There, localhost answers only
what a page loads (healthz included). Every device needs jin's own sign-in
(below). That is one lock, on a page that can run commands on your machines: put a
second one in front (Cloudflare Access, allowing only you), so nobody else reaches
jin's sign-in page at all. The address is set only from jin's own pages on loopback,
never from another device. The web app is updated with jin there, and stopped when
the home moves or is isolated (if it would not stop, **Problems** says so).

**jin's own sign-in, from another device.** jin asks for its own: your password
and a TOTP code from your authenticator (or a recovery code in place of the code,
never of the password), then a session cookie for that device (`HttpOnly`,
`Secure`, `SameSite=Strict`, 30 days). Every request not addressed to loopback
needs it, pages, actions and the relay alike; until the authenticator and the
password are both set up, no device signs in. The password is at least 12
characters, kept as an scrypt hash; changing it signs every device out. A code is
good for the step around now and only once. Wrong answers are locked out in two
ways, so that a stranger cannot lock you out:

- **Wrong passwords** lock out only the place they came from (five in ten minutes,
  for fifteen). The place is the connection's address, which the web server
  records itself (`x-jin-peer`, replacing any a client sends); when that is a
  tunnel or proxy on the same machine, the visitor it reports (Cloudflare's
  `CF-Connecting-IP`, else the last `X-Forwarded-For`, the one the proxy added). A guesser who makes up
  addresses only spreads guesses that each still need the password.
- **Wrong codes after the right password** lock every device: only someone who has
  your password gets that far. The panel says so; change the password then.

Both answers read the same ("That password and code are not right"), so a guesser
does not learn which was wrong.

**Approval from a signed-in device.** While another device is signed in, the
password and code are not enough: they make a request (`jin_waiting`, a cookie
for 5 minutes), and a signed-in device approves or denies it, in a prompt that
shows the browser, the address it came from and two words. The waiting device
shows the same two words, so you approve the device in front of you, not a
stranger's request made at the same moment. Only then does the new device get its
session; only a signed-in device sees the requests or decides them. Two cases need
no approval: the first device (none signed in, so there is nobody to ask), and a
recovery code in place of the code, for when no signed-in device is at hand. jin
on your Mac is told of both, a request waiting and a recovery code used (the home
keeps the notice; jin there shows it), and approves or denies a waiting request
too: the same prompt shows in jin's own pages on loopback, which ask the home's
daemon (`GET /api/login`, `POST /api/login/requests/<id>`), with claims (below)
in it as well. Every signed-in device is trusted to
approve: it already opens everything jin does.

**Claiming it, approved from your Mac.** The password and the authenticator are
set on the web server's claim page (`/claim`), at the public address like the
sign-in page. A browser there asks to claim; that asks nothing of it and sets
nothing. The home's daemon keeps the claim (the browser holds a random token, kept
there only as a hash), and jin on your Mac shows it under Machines → the home →
Sign-in, with the browser, the address it came from and two words, and notifies
you. The claim page shows the same two words, so you approve the browser in front
of you, not a stranger's claim made at the same moment. Only jin's own pages on
loopback approve or deny a claim: not a device signed in at the public address.
Once approved, the page sets a password, then shows a new authenticator key and
recovery codes, which count only once a code from that authenticator is typed
there (five wrong codes spend the claim). A claim lasts 15 minutes; at most five
wait at once, since anyone who reaches the address can ask (each one tells your
Mac). Changing the password or the authenticator goes the same way, and signs
every device out. The panel on your Mac shows the devices signed in (**Sign out**
for one, **Sign out everywhere** for all) and turns it off; the secret, the
password's hash, the sessions and claims under way are in `$JIN_HOME/login.json`
and `login-claim.json` (mode 0600) on the machine whose web server is reached,
which agents cannot read.

**The home reaching your machines (the hub setting) and the kill switch.** With
"Reach your machines" on, the home holds a key of its own into every machine set
up from this one: a line in `authorized_keys` (no agent or X11 forwarding,
labelled `jin-hub`), or on exe.dev, where only keys registered with exe.dev get
in, the key registered there scoped to those VMs. The machines hold no key into
each other or the home, so a compromised machine stays one machine; a
compromised home reaches them all, which is why the setting is off until turned
on and one switch takes every key back (with the key kept on this machine, so it
works with the home unreachable). **Isolate** cuts off a machine you suspect:
its tunnel stays closed, the home's access is revoked, jin's daemon there is
stopped, and for the home, the hub goes off everywhere and the line back to this
machine closes (this machine's daemon listens only on loopback, so the home then
has no way to it). Sign-ins the machine held cannot be revoked from jin; the
machine's page lists them with where each is revoked.

**Room agents' Claude folder.** Room agents on Claude Code run with
`CLAUDE_CONFIG_DIR=$JIN_HOME/claude` once that folder is signed in, so their
sessions stay out of your Claude app. The folder (mode 0700) links to your
Claude settings, CLAUDE.md, skills, agents, commands and plugins (so a hook or
permission rule you set applies to room agents as before), and holds a copy of
your MCP servers in its `.claude.json` (mode 0600: their settings may carry
tokens), refreshed before each turn. Its sign-in is its own (on a Mac, its own
keychain entry; jin never reads or copies yours); `claude auth status` with
that folder tells jin whether it is signed in. Transcripts move between it and
your own folder with the sign-in, so a session always resumes where it is.

**Notifications on your phone (Web Push).** A phone subscribes through the
web app; the daemon it talks to keeps the subscription in `$JIN_HOME/push.json`
(mode 0600, with the daemon's VAPID key) and posts each notice to the phone's
push service (Apple's, Google's, Mozilla's or Microsoft's: only those, so a
subscription cannot point the daemon at an address of someone's choosing).
Each notice is encrypted to the device (RFC 8291): the push service sees that
a push was sent, when, and its size, not its text (a task's name, what an agent
said). The endpoint is a capability (whoever has it and the keys can send to
that device), so it never leaves the daemon: the web app sees each device's id
(a hash) and label only. Removing a device on the Notifications page forgets it;
a phone that unsubscribes is dropped at the next push.

In 1 and 2, the tailnet is the authentication: anyone who can reach the port
can use jin as you. Keep the machine out of shared tailnet ACLs, and never use
`tailscale funnel`, which puts it on the public internet. A name in
`JIN_WEB_HOSTS` is trusted as fully as 127.0.0.1, so list only names that
resolve to your own machine.

### 8d. Codex as a machine's agent

A machine can start Codex instead of Claude Code in its agent tabs (Settings →
Claude Code, or the machine's card). What holds, and what differs:

- **Hooks are trusted before Codex starts, or it does not start.** Codex runs
  a hook only once it is trusted and skips an untrusted one without a word: an
  agent with no checks at all. jin passes its hooks with `-c` (the same text on
  every launch), lists them through `codex app-server` (`hooks/list`), trusts
  them (`config/batchWrite`, a `hooks.state` entry in `~/.codex/config.toml`,
  the only thing jin writes there) and checks again; if any is still untrusted,
  the tab is refused with the reason.
- **Deny rules and jin's secrets** apply as for Claude Code. An `apply_patch`
  call is checked as an edit of each file it touches. A hook that fails, or
  cannot reach the daemon, exits 2, which blocks the call; Codex runs a call
  whose hook crashed or timed out, so the hook never lets an error escape.
- **Outward actions need your approval in the terminal, through Codex's
  sandbox.** Codex ignores a hook's "ask". jin starts it with
  `-s workspace-write -a on-request` and the network off, whatever your Codex
  config says, so a push, a PR, a `gh` write or an upload cannot run until you
  approve it in Codex's own prompt. jin's rules see past git's own options
  (`git -C repo push` asks like `git push`). An outward MCP tool jin would ask about
  (sending a Slack message) is blocked in a Codex tab, since nothing would stop
  it. `jin-task` talks to jin on localhost, which the sandbox also blocks, so
  its commands ask too.
- **Choices you make in Codex stick.** "Don't ask again" for `git push` in
  Codex's prompt lets later pushes run without asking, as Claude Code's
  allow rules do.
- **A task's chats and agent rooms run on Codex too**, through
  `codex app-server` with jin as its client: the same trusted hooks deny what
  policy denies (a read-only room agent's edits included, checked against its
  session); a command that reaches out asks to leave the sandbox, and that
  request comes to jin's gate, an approval in jin for as long as it takes;
  every MCP tool call (jin's own tools, served through a bridge that knows the
  run by a random token, and your Slack, Linear...) is a request to jin's gate
  first.
- **Not covered:** jin's chat, the desks and doc chats stay on Claude (they
  work through claude.ai's connectors); jin's skills plugin is Claude Code
  only; a Codex session cannot be forked or moved to another machine.

### 8e. pi as a machine's agent

A machine can run pi instead (Machines → the machine → Coding agent),
in its terminal tabs, a task's chats and its agent rooms:

- **jin's extension checks every tool call, and pi waits for it.** pi loads
  `hooks/pi-extension.ts` given with `-e` (no project-trust step for an
  extension passed on the command line). Its `tool_call` handler asks the
  daemon before each call, built-in tools and MCP tools alike, including
  calls a code-mode script makes. pi blocks a call whose handler fails, so a
  daemon that cannot be reached means nothing runs.
- **In a tab**, deny rules and jin's secrets block the call; what jin asks
  about (a push, a PR, a message) is asked in pi's own prompt.
- **In a chat or room agent**, the session's gate decides: policy, the
  session's rules (a read-only room agent's edits) and an approval in jin,
  which pi waits for however long it takes. jin's own tools reach pi through
  the same token-scoped MCP bridge as Codex.
- **pi has no sandbox of its own**, so these checks are the only guard, as
  with Claude Code: guardrails against a misled model, not isolation.
- **Sign-in** is pi's own: `/login` in a pi tab on that machine (the Sign-ins
  card shows which providers pi holds a credential for, never the credential).
- **Not covered:** jin's skills plugin; forking a pi session or moving it to
  another machine.

### 8e′. Agent versions

jin's hooks for pi and opencode use each agent's extension API, which can change between
major versions without a word: opencode 2 stopped loading jin's plugin, so its calls would
have run unchecked. Each agent declares the versions jin has checked (pi 1.x, opencode 2.x);
jin reads `--version` on the machine and refuses another version as the machine's agent and
for every new tab and chat, saying why. Codex needs no list: jin refuses it unless Codex
itself reports jin's hooks as trusted, which an unknown version cannot fake.

### 8f. opencode as a machine's agent

A machine can run opencode instead, in its terminal tabs, a task's chats and
its agent rooms. Everything jin adds is passed for that launch in
`OPENCODE_CONFIG_CONTENT`; nothing is written to `~/.config/opencode`.

- **opencode 2 only.** jin's plugin (`hooks/opencode-plugin/`) is written for
  opencode 2's plugin API; opencode 1 is refused (see 8e′).
- **Always `--standalone`.** By default every opencode 2 client uses one shared
  background server that runs the tools with its own configuration, so a
  per-launch plugin would never load there. jin starts its tabs and chats with
  a private server that has jin's plugin.
- **jin's plugin checks every tool call, and opencode waits for it.** Its
  `tool.execute.before` hook is registered first (the plugin's other hooks only
  report status, each guarded so a renamed one cannot stop the check from
  loading). A call jin denies is rejected with jin's reason, and so is any call
  when the daemon cannot be reached. Calls a code-mode script makes go through
  the same hook one by one, so your MCP tools are checked inside scripts too.
- **In a tab**, a call jin asks about (a push, a PR, a message) goes to
  opencode's own approval prompt (`permission.assert`), showing the call, and
  runs only once you allow it; other calls run without prompting.
- **In a chat or room agent** (one `opencode run` per turn), the session's gate
  decides in the plugin, approvals in jin included; jin's own tools reach
  opencode through the same MCP bridge as Codex and pi, as direct tools
  (`codemode: false`).
- **No sandbox**, as with Claude Code and pi: guardrails against a misled
  model, not isolation. It signs in on the machine itself (the Sign-ins card
  runs opencode's ChatGPT device sign-in there; no credential passes through
  jin); a session cannot be forked or moved.

### 9. Network

- **Single-user today:** jin listens on loopback only, on your Mac and on each
  machine; machines are reached over SSH (other devices: 8c). Agents have the machine's outbound
  access.
- **Multi-tenant needs:** egress policy per sandbox (deny by default, allow
  package registries and required APIs), no access to cloud metadata
  endpoints or internal networks, port exposure only through an authenticated
  proxy, DNS and SSRF controls for any fetch the platform does on a user's
  behalf.
- **Zen:** sandbox network policy is part of the provider-neutral contract;
  public HTTPS gateway required for local Claude turns.

### 10. Model providers and terms

- **Single-user today:** your own Claude and Codex logins, used by you.
- **Multi-tenant needs:** consumer subscriptions cannot be pooled or shared
  across users; a hosted product needs API or enterprise agreements, per-user
  attribution, spend limits, and a decision on whether user content may be
  used for training (it must not be, for company data).
- **Zen:** per-owner provider connections ("personal Claude", "personal
  Codex") with a credential bank and usage reads.

### 11. Data retention, privacy and deletion

- **Single-user today:** SQLite on your VM; you decide.
- **Multi-tenant needs:** retention limits for feed content and transcripts;
  per-user export and deletion that covers backups, snapshots and logs;
  encryption at rest; regional residency if customers require it; a list of
  every place user content persists (database, object storage, sandbox
  snapshots, workflow history, telemetry, model provider).

### 12. Logging, telemetry and audit

- **Single-user today:** event rows in SQLite, local logs.
- **Multi-tenant needs:** redaction before export (no secrets or message
  bodies in traces); tamper-evident audit log of tool calls, approvals and
  admin actions; per-tenant access to their own audit trail; alerting on
  denied actions and anomalous outward activity.
- **Zen:** OpenTelemetry with export redaction; Temporal history kept
  secret-free.

### 13. Durable workflows and queues

- **Single-user today:** none; supervised processes and SQLite.
- **Multi-tenant needs:** if a workflow engine is added, payloads bounded and
  secret-free, per-tenant fairness and limits, idempotent activities so
  retries never repeat an outward action.
- **Zen:** Temporal owns retries and timers; payloads bounded and secret-free;
  events persisted before they are published.

### 14. Supply chain

- **Single-user today:** your pinned dependencies; the workspace's own repos.
- **Multi-tenant needs:** pinned and verified sandbox images, minimum release
  age for new packages, SBOMs, signature and provenance checks, review gate on
  base image upgrades, and no mutable tags anywhere in images that run user
  code.
- **Zen:** exact pins, seven-day minimum release age, checksum, registry
  signature and provenance checks, CycloneDX SBOM before promotion.

### 15. Abuse, cost and availability

- **Multi-tenant needs:** per-user quotas on sandboxes, model spend and
  outward actions; protection against crypto-mining and spam from sandboxes;
  noisy-neighbour limits; graceful degradation when a provider is down.

### 16. Multiple organisations per user

- **Single-user today:** each workspace profile has its own harness config
  directory, so one organisation's connectors and logins never reach another
  organisation's sessions; feed and tasks are filtered by profile.
- **Multi-tenant needs:** organisation membership as the unit of isolation
  for code, credentials and feed; a user who belongs to two organisations
  must not be able to move data between them through an agent (cross-org
  exfiltration via prompt or tool use).

### 17. Incident response

- **Multi-tenant needs:** the ability to revoke all of one user's or one
  organisation's credentials at once, kill their sandboxes, and reconstruct
  what an agent did from the audit log; documented contacts and timelines.

## What changes first if Jin goes multi-tenant

In order of risk, not effort: compute isolation (3), credentials out of the
sandbox (5), tenant-scoped data (2), outward-action approvals bound to the
owner (6), identity (1). The single-user design keeps the seams for these:
the workspace adapter, the harness profile per organisation, policy hooks, and
approvals as data. It does not implement them.
