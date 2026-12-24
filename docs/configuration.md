# Configuration

jin works with no configuration: the setup pages write what it needs. This page is for what
those pages do not cover, and for knowing where things are.

## Where jin keeps things

Everything is in jin's home directory, `~/.jin` (`JIN_HOME` changes it):

| File | What it holds |
| --- | --- |
| `config.yaml` | The settings below (all optional). |
| `workspaces/<id>.yaml` | One file per workspace jin uses. |
| `bridges/<name>` | Workspace bridges: programs that teach jin a kind of workspace it does not have built in. |
| `jin.db` | SQLite: tasks, chats and their events, the feed, approvals, docs, memory. |
| `daemon.json` | The daemon's address and its token (the web app's key to it; keep it private). |
| `machines/<id>.json` | Each machine you added: its host, its tunnel's port and its token. |
| `forwards.json` | The ports forwarded from machines to this one. |
| `logs/` | The daemon's and the web app's logs (the desktop app's services). |
| `release/` | The build `scripts/release-local.sh` installs. |

On a machine jin set up, the same layout sits in `~/.jin` there.

## `config.yaml`

```yaml
mode: local                        # local (your Mac) or vm (a machine without a desktop)
model: claude-opus-5-5             # jin's chats and the Claude Code sessions jin starts
port: 7317                         # the daemon's port
webOrigin: http://127.0.0.1:3917   # the web app the daemon accepts (or webOrigins: a list)
machines:                          # how jin sets itself up on the machines it adds
  home: .jin                       #   its home there, in the user's home directory
  port: 7317                       #   its daemon's port there
  service: jin-daemon              #   its systemd user service there
  source: committed                #   committed (git HEAD) or worktree (uncommitted changes too)
```

- **mode**: `vm` turns on the always-on work (collectors on timers) and turns off desktop
  notifications. Machines jin sets up get `vm`.
- **webOrigins**: a list, when more than one jin app talks to this daemon (the installed app and
  a development copy, on a machine both added). The `127.0.0.1` and `localhost` forms of each are
  both accepted.
- **machines**: the defaults are the real jin. A development copy sets its own, so its jin on a
  machine runs beside the real one (see [Development](development.md)).

## Workspaces

A workspace is where coding agents work. The setup pages write one file per workspace,
`workspaces/<id>.yaml`; jin can use several. When a machine has more than one, the new-task form
asks which, and a review goes to the one that has its pull requests' repos.

```yaml
id: web
adapter: git                 # cws (a composio workspace), git, or a bridge's name
root: /Users/you/repos/web   # git: a clone, or a folder whose subfolders are clones
github:
  owners: [acme]             # read from the workspace when left out
tracker: github              # where its tasks' issues live: linear, github, plane or none
profile:                     # optional: keep one organisation's logins apart
  claudeConfigDir: /Users/you/.claude-acme
  codexHome: /Users/you/.codex-acme
```

- **adapter** names the workspace provider. `cws` is a composio workspace (every platform repo
  and its `cws` tooling, which gives each task its own worktrees and setup). `git` is one clone,
  or a folder of clones; a task gets git worktrees outside the clones, never inside them: in
  `<root>/.jin-tasks/<task>/` for a folder of clones, and in `.jin-tasks/<name>/<task>/` beside
  a single clone (`~/repos/.jin-tasks/web/<task>/` for `~/repos/web`). A repo with git submodules gets them set up
  in each task's worktree, and the task's agent is told how a change to a submodule is made
  (a branch and pull request in the submodule's repo, then the new pin in the repo that holds it).
  Each task fetches its submodules again, so big submodules make a task slower to set up.
- **A bridge's name**: a kind of workspace served by a program in `bridges/<name>`. See
  [workspace bridges](../packages/workspace-bridge/README.md) for writing one. Once a bridge is
  there, its kind is offered when you add a workspace. jin leaves out a workspace whose bridge
  is gone, and says so under Problems.
- **tracker**: the provider's default when unset (a bridge may name one). A task's issue id (`ENG-123`, `acme/api#7`) is
  read with it, and its issue's events land under the task. **Issues** in the workspace's panel
  (its machine's page) sets it.
- **Plane** (`tracker: plane`, Plane Cloud or your own Plane): connect the machine under
  **Issues** once, with Plane's address (`https://app.plane.so` or yours), the workspace's slug
  (as in its links, `app.plane.so/<slug>/…`) and a personal access token (Plane: Profile
  settings → Personal access tokens). jin then shows a work item's title and state (an
  `@PROJ-12`, a task's issue) and links `…/<slug>/browse/PROJ-12/`. The connection is the
  machine's, in `plane.json`; agents read and close work items with Plane's own MCP server,
  which you add to your coding agent.
- **profile**: by default agents use the machine's own Claude Code and Codex logins. Point a
  workspace at its own directories to keep an organisation's connectors and logins separate
  (each needs its own sign-in).

## Coding agents

Each machine has a default coding agent for new agent tabs, task chats and rooms: Claude Code,
Codex, pi or opencode, picked on the machine's page (**Coding agent**), where each agent's
settings are too. jin's chat and the desk always run on Claude. How jin checks each agent's tool
calls, and what each one is allowed, is in [security.md §8d–8f](security.md#8d-codex-as-a-machines-agent).

## Environment variables

| Variable | What it does |
| --- | --- |
| `JIN_HOME` | jin's home directory (default `~/.jin`). |
| `JIN_PORT` | The daemon's port, over `config.yaml`. |
| `JIN_WEB_PORT` | The web app's port the desktop app starts and opens (default 3917). |
| `JIN_URL` | The page the desktop window opens (a development server). |
| `JIN_WEB_HOSTS` | Host names the web app answers besides loopback (a Tailscale name; see [security.md §8c](security.md#8c-reaching-jin-from-another-device-tailscale)). |
| `JIN_WEB_EMAILS` | Behind exe.dev's private proxy: the exe.dev accounts (comma-separated) that may use the web app; every request must carry one as `X-ExeDev-Email` ([security.md §8c](security.md#8c-reaching-jin-from-another-device-tailscale), `scripts/web-on-machine.sh`). |
| `JIN_WEB_REMOTE_ONLY` | `1`: the web app is opened only from other devices: no loopback name stands for you, and on localhost it answers only what a page loads, healthz included (set by `scripts/web-on-machine.sh`, for Reach from web). |
| `JIN_WEB_DIST` | The web app's build directory (lets a test build run beside a dev server). |
| `JIN_NO_TIMERS` | Set on a `vm` daemon to keep its collectors from running on timers. |
| `JIN_COMPOSIO_BIN`, `JIN_COMPOSIO_CONFIG_DIR` | Where the `composio` CLI and its sign-in are (defaults: on the PATH, `~/.composio`). |
| `BOBBY_BIN` | The Bobby binary PR badges open reviews in (default `~/.local/bin/bobby`). |
| `HUTCH_HOME` | The hutch toolchain the desktop build uses (default `~/.jin/toolchain/hutch`). |
| `JIN_REF` | `release-local.sh` and `deploy-machine.sh`: build or deploy another commit than HEAD. |
