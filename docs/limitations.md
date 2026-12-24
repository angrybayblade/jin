# Jin: known limitations

What jin 0.1.0 does not do, or does only partly, and what to do instead. Each item says
whether it is a design choice for a single-user tool or a gap to close.

## Scope

- **One person.** jin trusts whoever reaches 127.0.0.1 on your machine: there are no
  accounts, sign-in or roles. Everything a shared or hosted jin would need is listed in
  [security.md](security.md). *Design choice.*
- **macOS for the app; Linux (or macOS) for machines.** The desktop app, notifications and
  the Dock badge are macOS only. A machine is anything you reach with `ssh` that can run Bun;
  jin runs there as a systemd user service, or in the background without systemd. *Design
  choice for now.*

## Agents and safety

- **Guardrails, not a sandbox.** Agents run as you. jin's policy stops them reading its
  credentials, database and SSH keys, asks before outward actions and before `curl`/`wget`
  send data off the machine, and tells them never to follow instructions found in outside
  content. A misled model is stopped; a determined process running as you is not. The same
  holds for read-only room agents: they are kept from writing by tool patterns, not by an
  isolated filesystem. *Gap* for anything beyond one trusted user: see security.md §3.
- **Room agents answer only you.** An agent runs when you @-mention it; an agent mentioning
  another runs nobody. Agents see each other's final messages, not their reasoning. Each role
  keeps one resumed session, so a very long room grows those sessions until you clear the
  room (which starts every agent afresh and drops the messages); summarising and restarting
  an agent on its own is not built yet. There is no agent-kept state card:
  the room's outputs are its docs and the diff. *Deliberate for the first version.*

- **opencode 2 only.** jin's plugin is written for opencode 2's plugin API; opencode 1 is
  refused (the agent picker says so; `opencode upgrade` fixes it). pi is supported at 1.x.
  *Deliberate: the latest opencode only.*
- **opencode and pi sign in to their own providers.** A machine's Sign-ins card shows which
  providers each holds a credential for (credentials from environment variables are not
  counted). opencode signs in there with ChatGPT; another provider, or an API key, means
  `opencode auth login` on the machine. pi signs in only in its own terminal: `/login`
  in a pi tab there (pi has no sign-in command to drive). Their chats run one process per
  message (`opencode run`) or pi's RPC mode; their sessions cannot be forked or moved, and
  jin's skills are Claude Code only. *Gap.*
- **Codex covers a task's work, not jin's own chats.** On a machine set to Codex, its
  terminal tabs, task chats and agent rooms run Codex; jin's chat, the desks and doc chats
  stay on Claude, since they work through claude.ai's connectors. A Codex tab cannot ask you
  before an outward MCP tool (jin blocks it; a task chat or room asks in jin), cannot be
  forked, and asks you before each `jin-task` command (Codex's sandbox keeps the network,
  localhost included, off). jin's skills are added to Claude Code only. *Gap.*

## Integrations

- **Workspaces and issue trackers are pluggable; event sources are not.** A workspace
  provider (`cws`, `git`) and an issue tracker (`linear`, `github`, `plane`, `none`) are each a small
  contract you can add to; a new kind of workspace can also be a
  [bridge](../packages/workspace-bridge/README.md), a program outside jin. A bridge can't yet
  install its workspaces, add machine tools, or add approval rules: its workspaces are added
  by path. jin doesn't copy bridges to machines; put each machine's in its own
  `~/.jin/bridges`. The feed and desks (Slack, Gmail, Linear and Notion events) come
  through Composio only, and the GitHub feed through `gh`. *Gap.*
- **Linear issue links need one Linear link first, after every restart.** An issue's page
  lives at `linear.app/<workspace>/issue/<ID>`. jin learns `<workspace>` from the first
  Linear URL it sees (a link on a task, or a Linear item in the feed) and keeps it only in
  memory, so after the daemon restarts an issue shows its id without a link until it sees
  one again. A `tracker: { id: linear, workspace: <slug> }` setting would remove the wait.
  *Gap.*
- **Plane is read when asked, not followed.** A work item's title and state are read when jin
  shows it; its changes don't reach a task's Activity as they happen (no Plane events yet), and
  jin gives agents no Plane tools of its own: they use Plane's MCP server, if you add it. A
  Plane link is known by its `…/browse/PROJ-12/` form; an older link with ids in it is not.
  *Gap.*

## Reaching jin

- **Reach from web stops at the home's loopback.** jin runs its web app there for your address;
  the tunnel or proxy that brings the address to it, and its certificate, you set up yourself.
  Opening this Mac's own jin by a Tailscale name needs `JIN_WEB_HOSTS` in the web server's
  environment, which an app opened from the Dock does not pass on. Details:
  [security.md §8c](security.md#8c-reaching-jin-from-another-device-tailscale).
  *Gap.*

## Errors

- **Most failures are shown; some fall back quietly.** Failed actions show the daemon's
  reason, background failures land in **Settings → Problems**, and interrupted jobs and room
  turns resume or say they stopped. About a hundred places still fall back silently on
  purpose (a missing optional file, a machine that does not answer a probe, a badge count
  that cannot be read). Some of those would be better reported. *Gap, low risk.*

## Development

- **Keep a development `JIN_HOME` out of `/tmp`.** macOS deletes files in `/tmp` that have
  not been opened for three days, and `config.yaml` and machine records are read only at
  startup. Use a folder in your home directory (the README does).
- **Use webpack for the dev server.** `next dev` with Turbopack reloads task pages in a loop;
  run it with `--webpack` (the README does).
