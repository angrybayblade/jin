# Guide

What each part of jin is for and how to use it. The design behind it is in
[design.md](design.md); what it does not do yet is in [limitations.md](limitations.md).

- [The window](#the-window)
- [jin's chat](#jins-chat)
- [The desk](#the-desk)
- [Tasks](#tasks)
- [Approvals and policy](#approvals-and-policy)
- [Docs](#docs)
- [Memory](#memory)
- [Machines and the home](#machines-and-the-home)
- [Settings](#settings)
- [Reaching jin from another device](#reaching-jin-from-another-device)

## The window

The sidebar lists jin's chats, your docs, and the tasks on every machine, grouped by machine. Its
footer opens Machines, settings, notifications and the desk.

| Keys | What they do |
| --- | --- |
| ⌘K | Command palette (`>` for commands, `#` to search in files) |
| ⌘P | Find a file in the open task |
| ⌘⇧F | Search in the open task's files |
| ⌘E, or Ctrl+Tab in the app | Switch between recent tabs (keep ⌘ held, press E again to move) |
| ⌘⇧N | New task |
| ⌘T, ⌘W, ⌘1–9 | New, close and pick a task's or chat's tabs (in a split task, the focused pane's) |
| ⌘\ | Split a task's open tab into a pane of its own, to the right |

The Dock badge counts the agents and approvals waiting on you.

## jin's chat

A chat with jin itself (Claude, through the Agent SDK), for anything across your work: what
happened, what to do next, drafting a reply, setting up a hook. It has jin's tools (your tasks,
the feed, docs, memory, machines) and your connectors; anything outward waits for your approval.
Each chat is listed in the sidebar; mention a PR, an issue or a task with `@`, and a skill with
`/`.

## The desk

Everything that came in from GitHub, Slack, Linear, Notion and Gmail, kept to what involves you
(your PRs and reviews asked of you, DMs and threads you are in, pages and issues that are yours or
mention you). A small model triages each new item: how soon it needs you, how bad it is to miss,
what it asks of you, work or personal.

- **Needs you now** comes first, then a group per task (anything a task follows lands in it),
  then **Work** and **Personal**. Each group folds low-priority and probably-done items away.
- **Done**, **Later** and **Dismiss** on a row move it at once. jin marks items it thinks were
  handled since (you replied, it was merged) as probably done, and you can reopen them.
- A row jin thinks belongs to a task offers to link it.
- The desk agent on the right catches you up, prioritises and drafts replies. It is one
  conversation that carries on, so it remembers what you have seen.

GitHub comes from your `gh`; the rest needs [live events](#live-events).

## Tasks

A task is one piece of work in a workspace, with its own checkout: git worktrees beside your
clones, so agents never touch the copy you work in. **New task** (⌘⇧N) asks for the machine,
the workspace (when the machine has more than one) and the kind:

- **Change**: work on an issue (its id, like `ENG-123`, names the task and links the issue).
- **Review**: review one or more pull requests.
- **Scratch**: an experiment, thrown away whole when you are done.

and whether to start in agent tabs or in the room. Setup (worktrees, installs, the workspace's
own steps) runs in the background; the task opens when it is ready.

### Side by side: panes

A task's tabs sit in a bar above what they show; the top bar holds the task's title, its pull
requests and the panel buttons. The tabs can be split into panes, side by side or one above the
other, each with its own tab bar. An agent beside its diff, two agents at once, a file beside the room.

- **Split**: drag a tab to the edge of a pane (the half it would take lights up), or right-click
  it for **Split right** or **Split down**, or press ⌘\. Drop it in the middle of another pane to
  move it there; **Move to the next pane** does that from the menu.
- **Resize**: drag the line between two panes; double-click it to make them even.
- **The focused pane** (a line along the top of its tab bar) is where new tabs open, files from
  the tree and the palette included, and what ⌘W, ⌘1–9 and ⌘\ act on. Click a pane to focus it.
- A pane closes when its last tab leaves it. A tab is in one pane at a time (a terminal has one
  size). An agent you can see in any pane does not notify you while you watch.
- The panes are remembered per task, in this browser. A phone shows one pane with every tab.

### Agent tabs and the room

- **Agent tabs** run the machine's coding agent (Claude Code by default; Codex, pi or opencode,
  per machine) in its own terminal UI, in persistent terminals: close the window, come back later,
  and they are still there. Shell tabs sit beside them. Each agent starts with the task's
  pre-context: what jin's long-term memory knows that bears on it.
- **The room** is you and several agents, each with a role. An agent takes a turn only when you
  `@`-mention it (`@all` for everyone); it is given the room since its last turn and only what
  the others said last, each with its hand-off: the files that turn changed, the docs it made or
  touched, and the checks it ran (tests, typecheck, lint, builds) and whether they passed, so it
  reads the source instead of trusting a summary. Tag docs, files, PRs and issues in a message to
  hand them over.
- **Routing**: a message that names nobody goes to the agents a small model (Haiku) picks. It
  reads their roles, the thread's last 12 messages and its own earlier picks there (when you
  named someone else next, it was wrong), and sends a follow-up to the agent you were talking
  with, unless it asks for work that agent cannot do; several agents go in the order they should
  work. It may pick nobody. A chip on the message says who and why. An `@` always wins, and the agents' own
  messages are never routed. **Auto-route** by Send turns it off for
  the room; ⌥↵ (Alt+Enter) sends one message without routing it. **Routing** in the agents' panel
  sets it up for the room: on or off, the model that picks (Haiku unless you choose another,
  Codex's included; in fast mode where the model has one, unless you turn it off), and your own
  rules for who takes what ("API questions go to @engineer"), which win over its judgement.
- **Room agents stay out of your Claude app.** On Claude Code, they keep their sessions in a
  Claude folder of jin's own (`~/.jin/claude`), with your settings, skills and plugins linked in
  and your MCP servers copied before each turn. That folder signs in on its own, once: run
  `CLAUDE_CONFIG_DIR=~/.jin/claude claude` and sign in there. Until you do, room agents use your
  own Claude folder and show in the app as before. A workspace with a Claude profile of its own
  keeps using that.
- **Agents can bring in each other**, with your approval: an agent (or an agent tab) that
  `@`-mentions another in its message asks you to let it take a turn on it. **Approve** or
  **Decline** above the composer (open the row to read the message); the Room tab and a
  notification say it waits. Every step asks, so agents never set each other off on their own.
- The agents' panel collapses to a rail of their marks, like the sidebar; hover one for its name and
  state, click it to mention the agent, right-click for its menu.
- **Each agent's model**, in its profile, is any the machine's coding agents list: Claude Code's,
  Codex's (and pi's and opencode's once signed in), so one room can mix them. It runs on the one
  its model belongs to; unset, on the machine's default. Moved to another coding agent, it begins
  a new session.
- **Room agents are set up like agent tabs**: the task's rules and brief, what it follows (PRs,
  issue, threads), the whole workspace readable, and the task's skills (`/jin:<name>`). They
  attach pull requests and read the task's context with jin's tools (`attach_pr`,
  `task_context`) instead of `jin-task`; splitting off a sub-task is yours.
- **Steer a working agent** with the arrow on its live turn: a one-line note it takes at its
  next step, as when you type while Claude Code works in a terminal (Claude, Codex and pi; an
  agent that cannot take one mid-turn gets it as its next turn). The note is said in the thread
  for the others. **Stop and redirect** stops the turn instead, and the note starts the next one.
- **Long work in the background**: an agent (on Claude) that runs a test suite or a build in the
  background keeps its turn until the work settles; it is woken with the result and answers then,
  as Claude Code in a terminal is. Its state says what it is waiting on, and its hand-off counts a
  background check as passed or failed only once it finishes. Background work alone gives up
  after 30 minutes (`JIN_BACKGROUND_WAIT_MIN`), ending that work with the turn; the room says so.
- **Questions mid-turn**: when an agent asks you something (Claude's AskUserQuestion), its turn
  waits, the room says so in the thread, and a card above the composer offers its options or your
  own words. A steer note answers it too. Stopping the turn leaves it unanswered.
- **After a restart**: an agent jin cut off in the middle of a turn says so in its thread, and
  **Continue** (beside it in the roster) carries the turn on there, telling it to check the state of
  the work first. It does not carry on by itself, as a terminal tab does not.

### Threads in the room

The room's conversation is **General**; open more threads with **+ New** in the thread's head,
and switch between them from the thread's name (a dropdown, with the unread count of the
others). Each has a title, what it is about and its rules (what may and may not be discussed there). Every agent
reading a thread is handed its rules first.

- **Room agents** run when you `@`-mention them in a thread (or approve another's mention) and are given that thread's unread
  messages; they reply there.
- **Agent tabs** (Claude Code, Codex, pi, opencode) take part once you add them under **Tabs** in
  the room's roster. They never run on a mention: ask the tab to check the room, and it reads and
  posts through jin's room tools.
- Each participant has its own read marks: asking for unread returns what it has not read and
  marks it read. Agents can also read the last messages and search (words or a regular
  expression). They cannot edit posts; you can delete any.
- **Close** a thread when it is done, with an optional conclusion: it takes no new posts, and the
  conclusion goes in the task's journal as a decision, so a merge cleanup or **Wrap up** keeps it.

### The graph

The graph icon in the task's bar opens its journal as a tab: what the task's agents decided, did
and found, in time order, a lane per concern. It shows what each row rests on, what replaced it,
and what to revisit because it rests on something since replaced. Hover a row for its details; pick
it to see what a change to it reaches, and to open the files it names.

- **New path**: each row is also a checkpoint of the code, uncommitted files included. A new path
  from a row keeps the files or puts them back as they were then (how they are now is pinned
  first); the rows after it are left behind, faded, not deleted. Agents can do the same, and ask
  you before any file goes back.
- **From earlier tasks**, beside the graph while no row is picked: what long-term memory holds that
  bears on this task. Add or remove picks; every agent in the task starts with them.

### The side panel

- **Files**: the task's files, with an editor and diffs.
- **Activity**: what the task follows: its PRs and issue (linked by themselves) and Slack threads,
  channels, Notion pages and docs you link. Open a PR or an issue to read its threads: review
  threads with their file and line, conversation comments and reviews' verdicts; a Linear
  ticket's comment threads. **Resolve**, **Unresolve** and **Reply** act on GitHub or Linear as
  you. Bots' and resolved threads are hidden until you ask. Slack and Notion show their events.

A task's PRs show as badges in its top bar (state, checks, review), attached when an agent opens
one. The PR icon there (a dot when one needs you) shows or hides them. Each PR badge also opens the PR in [Bobby](security.md#8a-companion-apps-bobby), if you use
it.

### Finishing a task

When all of a task's PRs are merged, jin's cleanup hook keeps what the task learned in memory,
archives the task and, when it can, closes its issue (each outward step waits for you).
**Wrap up** in a task's menu does the memory part for any task.

## Approvals and policy

Every tool call an agent makes passes jin's policy first, whichever agent runs. Dangerous calls
are refused; anything outward (pushing, messaging, commenting, closing an issue) asks you. Claude
Code asks in its own prompt, Codex through its sandbox, pi and opencode in their prompts in tabs;
chats ask in jin. Waiting approvals show in the chat they came from and in the sidebar, and
notify. The details, agent by agent, are in [security.md](security.md).

## Docs

jin's docs are specs, RFCs and notes you write with jin, on the home. Comment on a passage,
suggest a change, ask jin about a doc in a chat beside it, and restore an earlier version. Agents
create docs, read them, comment on them and suggest edits through jin's tools. **Notion** on a
doc's page syncs it to a Notion page you pick, only when you press it; nothing comes back from
Notion.

## Memory

When a task is merged or wrapped up, jin keeps what no record holds: decisions with the reasons
behind them, and facts nobody wrote down. What commits, PRs, issues and threads already say stays
there; a task's summary points to them. Agents never add to memory themselves. Every new agent
starts with the memories that bear on its task, and agents search memory as they go.
**Settings → Memory** lists what was kept, to search, reword or forget.

## Machines and the home

**Machines** lists this Mac and every machine you added. A machine's page gives its setup, its
sign-ins, workspaces, forwarded ports, coding agent and the home, each in a line; pick one for
its detail in the side panel.

- **The pencil** by a name renames it. Another machine's name is this jin's name for it (the home
  keeps its own). This machine's name replaces "This machine" everywhere, and the home learns it.
- **Update jin** copies this Mac's jin to the machine and restarts it (agent sessions resume).
- **Ports** forwards a port of the machine to this Mac's loopback, reopened whenever it drops.
- **Coding agent** picks what new tabs, task chats and rooms run there, and holds each agent's
  settings.
- **Home** makes the machine the home for your chats, desk, docs and memory (see
  [Getting started](getting-started.md#5-make-a-machine-your-home-optional)).
  **Reach your machines** (on the home's panel, off by default) gives the home a key of its own and
  puts it on every machine set up from this one, and on each you add later, so the home (and jin
  on your phone) reaches them while this machine sleeps. The key carries no forwarding and is
  labelled `jin-hub`; the machines cannot reach each other. If the home were compromised, they
  would be: turning it off takes the key off every machine. On exe.dev, whose SSH front door
  takes only keys registered with exe.dev, the key is registered there instead, scoped to exactly
  those VMs (`ssh exe.dev ssh-key add --vm=…`, run by this machine).
- **Isolate** on a machine (its header) is the kill switch for one you think is compromised: its
  tunnel closes and stays closed, the home's access to it is revoked and jin's daemon there is
  stopped; isolating the home turns the hub off everywhere and closes the line back to this
  machine. Its page then lists what it was signed in to, and where to revoke each (signing out on
  the machine revokes nothing). **Clear isolation** once it is checked or rebuilt.

## Settings

Each settings page lists its parts in the middle; pick one for its detail beside it.

### Live events

Composio, signed in on the home, brings Slack, Linear, Notion and Gmail events: its sign-in, the
project, the apps you connected, which events come in (and which Linear teams), and the listener
with what arrived lately. GitHub is read with `gh` every 2 minutes.

### Hooks

When something happens (a task's PRs all merged, a live event that matches a filter), an agent
follows your instructions in a new jin chat, once per event. The agent has jin's tools and your
connectors; outward steps wait for you. Each hook has a switch, its event, an optional filter
(`field=value` per line), instructions and its recent runs.

### Skills

Your `SKILL.md` files, tagged. A task's coding agent gets the skills tagged for its kind, as
`/jin:<name>`, from its next tab.

### Notifications

Which live events notify, per app. Finished turns, approvals and finished setups always notify,
unless notifications are off (the bell in the sidebar: with sound, silent or off).

**Phones.** jin on your phone gets the same notifications, from the home (it needs jin at your
https address: [Reaching jin from another device](#reaching-jin-from-another-device)). On an
iPhone or iPad, add jin to the Home Screen first (Share, then **Add to Home Screen**; iOS 16.4
or later) and open it from there. Then open **Notifications** in jin on the phone and tap
**Allow on this device**. While you use jin on any device, and for two minutes after, your phones
stay quiet; a tap opens the place in jin; the icon's badge counts what arrived since you last
opened jin. **Phones** lists each device: pick one to **Remove** it. Notices from your Mac's own
tasks go to the home for your phones too.

### Problems

What jin did in the background that failed (syncing PRs, tunnels, lookups), per machine, to read
and clear.

## Reaching jin from another device

jin listens on loopback only. With a home (an always-on machine), open it at an address of yours:

1. **Machines → the home → Reach from web**: type the address (`jin.example.com`) and **Turn
   on**. jin builds its web app, puts it on the home and starts it there, on the home's
   loopback, and forwards it to this Mac (it shows under the home's Ports).
2. **Sign-in from other devices → Claim**, just below, opens `https://<address>/claim` (any
   browser can open it there). **Ask to claim** shows two words; the panel here shows the same
   two with **Approve** and **Deny** (and jin notifies you). Once approved, set a password, scan
   the code with your authenticator, keep the recovery codes, and type a code to finish. Another device signs in with both: the password
   and the authenticator's code. Once one device is signed in, each next one also needs
   approval: it shows two words, and a prompt on a signed-in device, or in jin on this Mac,
   shows the same two (a
   recovery code skips this, for when none is at hand). **Change…** (or the sign-in page's
   "Lost the password or the authenticator?") opens it again, for a new password or a new
   authenticator, approved here the same way.
3. Point the address at what the panel shows (`http://127.0.0.1:3917`, on the home), with a
   Cloudflare Tunnel or another https proxy running on the home.

Updating jin on the home updates the web app too. The other ways in (an SSH tunnel, Tailscale,
exe.dev's proxy), and what each one changes, are in
[security.md §8c](security.md#8c-reaching-jin-from-another-device-tailscale).
