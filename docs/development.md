# Development

How to work on jin: a development copy that runs beside the jin you use, how the code is laid
out, and the checks every change passes.

## A development copy

Run jin from your checkout with its own home and ports, so the installed app (`~/.jin`, ports
7317 and 3917) keeps working while you change things:

```bash
export JIN_HOME=$HOME/.jin-dev && mkdir -p $JIN_HOME   # not /tmp: macOS cleans it
cat > $JIN_HOME/config.yaml <<'YAML'
port: 7417
webOrigins: [http://127.0.0.1:3937]
machines:              # on machines it adds, its own jin beside the real one
  home: .jin-dev
  port: 7318
  service: jin-dev-daemon
  source: worktree     # copies this checkout's files as they are, uncommitted changes included
YAML

bun run --cwd apps/daemon start                                        # the daemon, on 7417
(cd apps/web && JIN_WEB_DIST=.next-dev bunx next dev --webpack -H 127.0.0.1 -p 3937)
(cd apps/desktop && JIN_URL=http://127.0.0.1:3937 hutch electrobun dev)  # optional: the window
```

Machines added in the development copy get a second jin, in `~/.jin-dev` on port 7318, beside
the real one in `~/.jin` on 7317; the two share only the tools (bun, gh, the agent CLIs) and the
workspaces you point them at. **Update jin** on such a machine sends your working tree again.
Leave `machines:` out and the copy sets up the real jin on machines, as the installed app does.

The daemon does not reload on changes; restart it after editing `apps/daemon`. The web app
reloads as you edit.

## Layout

```
apps/
  daemon/    Bun: everything long-lived. SQLite, workspace providers (adapters/: cws, git,
             bridge),
             issue trackers (trackers/: linear, github, plane), terminals, coding agents
             (harness/: Claude Code, Codex, pi, opencode) and their hooks and policy, the
             feed and desk, Composio events, chats (Agent SDK) with approvals, machines over
             ssh, docs, memory. One process per machine.
  web/       Next.js (App Router): every page. Server components and actions talk to the
             daemon with its token; the browser gets one-time tickets for websockets.
  desktop/   Electrobun: the macOS window; starts the daemon and web app from the release.
packages/
  workspace-bridge/  the workspace bridge protocol's types, runBridge (a TypeScript helper)
             and an example bridge; the daemon imports only its types
tests/
  acceptance/  black-box tests against a real daemon and web build, with fake gh and cws
  smoke/       every page in WebKit, desktop and phone sizes
scripts/       check.sh, release-local.sh, deploy-machine.sh, acceptance.ts
docs/          what you are reading
```

How the pieces fit, and why, is in [design.md](design.md).

## Checks

```bash
bun run check        # what CI runs on every push and pull request
```

`scripts/check.sh` runs the type checks, the daemon's unit tests (`bun test apps`), and the
acceptance suite, which builds the web app and drives it in WebKit, including the smoke check of
every page. Nothing in it deploys, calls Claude or needs a secret: agents are a scripted
stand-in. It needs Chrome (`CHROME_PATH` when it is not in the default place) and Playwright's
WebKit (`node node_modules/playwright-core/cli.js install webkit`).

Smaller loops while you work:

```bash
bun test apps/daemon/test/links.test.ts    # one test file
bun run --cwd apps/daemon typecheck
bun run --cwd apps/web typecheck
bun run acceptance                         # the acceptance suite alone
```

## Conventions

- **Commits** are [Conventional Commits](https://www.conventionalcommits.org), one logical
  change each: `feat(machines): …`, `fix(terminal): …`, `perf(web): …`, with what changed and why
  in the body.
- **Every change is tried in a development copy** before it ships.
- **The changelog** gets a line under **Unreleased** for anything a user would notice.
- **Comments say why**, in plain words; the code says what.
- **The UI never shows focus or state with an outline**; a tint or a border does.
- **Settings pages** give each part a line or a row in the middle, and its detail in the side
  panel beside it.

## Working on the daemon against a machine

To try daemon changes on a machine without rebuilding the app:

```bash
scripts/deploy-machine.sh <ssh-host>            # this checkout's committed daemon
JIN_REF=<commit> scripts/deploy-machine.sh <host>
```
