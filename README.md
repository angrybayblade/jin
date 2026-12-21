<p align="center">
  <img src="apps/desktop/icon.svg" width="112" alt="jin">
</p>

<h1 align="center">jin</h1>

<p align="center">
  A personal orchestrator for one engineer's work.<br>
  It catches you up, helps you decide what matters, and runs coding agents on it,<br>
  on your Mac and on the machines you reach over SSH.
</p>

<p align="center">
  <a href="docs/getting-started.md">Get started</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="docs/design.md">Design</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

jin is single-user by design. It runs as a desktop app on your Mac, with a daemon on each machine
you add, and it keeps everything on machines you control. It stores no credentials of its own:
GitHub goes through your `gh`, coding agents through their own sign-ins, and Slack, Linear, Notion
and Gmail through your Composio account.

## What it does

- **Catches you up.** One desk for GitHub, Slack, Linear, Notion and Gmail, kept to what involves
  you. A small model triages each item: what needs you now, a group per task, then work and
  personal. Desktop notifications for what matters, never for what you are already looking at.
- **Runs coding agents on the work.** A task is a workspace checkout for one issue, PR review or
  experiment, with Claude Code (or Codex, pi or opencode) in persistent terminals you can leave
  and come back to, an agent room where several agents work together, files, diffs and its PRs.
- **Keeps you in charge.** Every tool call an agent makes passes jin's policy; anything outward
  (a push, a message, a comment) waits for your approval.
- **Follows the work around.** A task's Activity shows its PRs and issue with their review
  threads, which you can read, resolve and reply to without leaving jin.
- **Remembers.** When a task is merged or wrapped up, jin keeps what no record holds (decisions
  and their reasons, facts nobody wrote down), and every new task starts with what bears on it.
- **Reaches your machines.** Add any host you can `ssh` to: jin installs what it needs, runs its
  own daemon there, forwards its ports, and can make it the always-on home for your chats and desk.

And a chat with jin itself, docs you write with it (synced to Notion when you ask), hooks that
start an agent when something happens, and skills handed to the tasks that need them.

## Quick start (macOS)

You need [Bun](https://bun.sh) 1.4, Node 24, git, Xcode's command line tools and the hutch
toolchain for the desktop build.

```bash
git clone https://github.com/angrybayblade/jin && cd jin
bun install
./scripts/release-local.sh    # builds this commit and installs ~/Applications/jin.app
```

Open **jin** from Applications. A fresh install opens **Set up jin**: pick or install a
workspace, and sign in to GitHub and Claude Code. The whole first run is in
[Getting started](docs/getting-started.md).

## Documentation

| Doc | What is in it |
| --- | --- |
| [Getting started](docs/getting-started.md) | Install, the first run, adding a machine, making it your home. |
| [Guide](docs/guide.md) | Chats, the desk, tasks and their agents, Activity, docs, memory, settings. |
| [Configuration](docs/configuration.md) | `config.yaml`, workspaces, coding agents, environment variables. |
| [Workspace bridges](packages/workspace-bridge/README.md) | Teach jin a new kind of workspace with a small program, in any language. |
| [Development](docs/development.md) | A development copy beside the real one, the layout, the checks. |
| [Releasing](docs/releasing.md) | Versions, tags, and updating your Mac and machines. |
| [Design](docs/design.md) | What jin is, how it fits together, and why. |
| [Security](docs/security.md) | What the single-user version relies on, and what a hosted jin would need. |
| [Known limitations](docs/limitations.md) | What jin does not do yet, and what to do instead. |

## Status

jin is pre-1.0 and changes quickly. The latest release is
[0.1.0](https://github.com/angrybayblade/jin/releases/tag/v0.1.0); 0.2.0 is next, and what has
landed since is under **Unreleased** in the [changelog](CHANGELOG.md).
