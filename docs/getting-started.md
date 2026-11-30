# Getting started

From a fresh checkout to jin running on your Mac, catching you up, and working on a machine you
reach over SSH.

## 1. Install on your Mac

You need:

- [Bun](https://bun.sh) 1.4 and Node 24
- git, and Xcode's command line tools (`xcode-select --install`), for the notifier
- the hutch toolchain for the desktop build, in `HUTCH_HOME` (default `~/.jin/toolchain/hutch`)

```bash
git clone https://github.com/angrybayblade/jin && cd jin
bun install
./scripts/release-local.sh
```

`release-local.sh` builds the commit you have checked out into `~/.jin/release/app` (a
production web build, separate from the checkout you work in) and installs
`~/Applications/jin.app`. Run it again whenever you want the newest commit: it rebuilds,
restarts jin's services and reopens the app.

Open **jin** from Applications. The app starts jin's daemon (on `127.0.0.1:7317`) and its web
app (on `127.0.0.1:3917`) when they are not running, and leaves them running when you close the
window. Logs are in `~/.jin/logs`; everything jin keeps is in `~/.jin`.

## 2. Set up jin

A fresh install opens **Set up jin**. Two things make jin ready:

- **A workspace**, where coding agents work. jin finds the ones on this Mac and offers them; you
  can also install one, clone a repo (`owner/repo` or a git URL, cloned into `~/repos/<name>`),
  or point at a folder. Two kinds are built in: a **composio workspace** (`cws`, every platform
  repo with its tooling) and a **git** workspace (one clone, or a folder of clones).
- **GitHub and Claude Code, signed in.** Pick each in the list and press **Sign in**: it opens
  your browser, and any code to enter shows in the panel. A tool that is not installed offers
  **Install** first. Codex, pi, opencode and Doppler are optional.

When both are done, the page says jin is ready. **Open jin**.

## 3. Catch up: live events

jin's desk reads GitHub with your `gh`. For Slack, Linear, Notion and Gmail it uses
[Composio](https://composio.dev) with your own account. Open **Settings → Live events**:

1. **Composio**: install its CLI (one click) and sign in.
2. **Project**: pick the Composio project jin's triggers live in.
3. **Accounts**: connect the apps you use.
4. **Events**: switch on the ones you want (for Linear, pick the teams to watch).

Events land on the desk, kept to what involves you, and the ones that need you notify.
**Settings → Notifications** chooses which kinds notify, per app.

## 4. Add a machine

Any host you reach with `ssh` (a dev VM, a cloud box) can run tasks. jin uses your SSH keys and
`~/.ssh/config`, without prompting, so check first that `ssh <host>` works in a terminal.

Open **Machines** (the sidebar's footer) and type the host under **Add a machine**. jin connects,
installs git, Bun, gh and Claude Code there (gh without sudo, from GitHub's own release), copies
its daemon, starts it as a user service and opens a tunnel back. Watch the steps in the side
panel. Then, on the machine's page:

- **Sign-ins**: sign in to GitHub and Claude Code there. Nothing is copied from your Mac.
- **Workspaces**: add one, as on your Mac.
- **Coding agent**: pick what new tabs and task chats run there (Claude Code, Codex, pi or opencode).
- **Ports**: forward a dev server or a database to your Mac's `localhost`.

Its tasks show in the sidebar under the machine's name.

## 5. Make a machine your home (optional)

Your chats, the desk, docs and memory live on one machine, the **home**: at first, your Mac. A
machine that is always on keeps the desk going while your Mac sleeps. On the machine's page, open
**Home → Use as home**. jin moves everything over (chats with Claude's memory of them, approvals,
the desk, docs, long-term memory and their settings) and the app switches to it. Then give the
home its own SSH key and connect it to your other machines, so it can reach them when your Mac
is closed. **Stop** brings the home back.

## Next

- [The guide](guide.md): everything jin does, page by page.
- [Configuration](configuration.md): `config.yaml`, workspaces and the rest.
- [Known limitations](limitations.md), before you rely on something.
