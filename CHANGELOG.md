# Changelog

## Unreleased

- **Plane as an issue tracker.** A workspace's issues can live in Plane (Plane Cloud or your
  own): pick **Issues** in the workspace's panel on its machine's page, and connect the machine
  with Plane's address, the workspace's slug and a personal access token. `@PROJ-12` and a task's
  work item then show its title and state, and Plane links (`…/browse/PROJ-12/`) link to a task.
  Agents read and close work items with Plane's MCP server, which you add yourself.
- **The room's router reads the thread better.** A message that names nobody goes to the agent you
  were talking with, unless it asks for work that agent cannot do. The router reads the thread's
  last 12 messages, each long one with its end (where an agent asks you something), and its own
  earlier picks: when you named someone else next, it knows it was wrong. Its answer comes back in
  a fixed shape (only the room's agents), and its calls, like jin's other small-model calls, no
  longer show as sessions in your Claude Code (or Codex) history.
- **Notifications on your phone.** jin on your phone (on iPhone, added to the Home Screen) gets
  the same notifications as your Mac, sent by the home: open **Notifications** there and tap
  **Allow on this device**. Quiet while you use jin anywhere (and two minutes after); a tap opens
  the place; the icon's badge counts what arrived. Your Mac's own tasks reach your phone too.
  Each notification is encrypted to the device, so the push service cannot read it.
  **Send a test** on the Mac reaches your phone too, even while you use jin.
- **Side by side: a task's tabs split into panes.** Drag a tab to a pane's edge (or right-click
  it: **Split right**, **Split down**; or ⌘\) to see an agent beside its diff, two agents at
  once, or a file beside the room. Drag the lines between panes to resize them; double-click to
  make them even. New tabs open in the focused pane, and the layout is remembered per task. An
  agent you can see in any pane does not notify you.
- **A task's top bar: its title first.** The tabs moved into a bar of their own above what they
  show (each pane's, once split); the top bar starts with the task's title, and its pull requests
  collapse behind one icon, with a dot when one needs you.
- **The room's threads are a dropdown** on the current thread's name, not a column: more room for
  the conversation. **+ New** in the thread's head opens one.
- **Workspace bridges: any kind of workspace.** A bridge is a small program, in any language,
  in `~/.jin/bridges/<name>`. It tells jin a workspace's repos and tasks, and makes and removes
  tasks; jin does the rest (agents, rooms, reviews, numbering, a plain brief). Once it is there,
  its kind is offered when you add a workspace. `packages/workspace-bridge` has the protocol,
  a TypeScript helper, an example, and the [guide](packages/workspace-bridge/README.md).
- **Git workspaces with submodules.** Each task's worktree gets its submodules set up, and its
  agent is told how a submodule change lands (a PR in the submodule's repo, then the new pin).
  Cloning a repo in jin clones its submodules too.
- **Choose the workspace for a task.** When a machine has more than one workspace, the
  new-task form asks which. A review goes to the workspace that has its pull requests' repos
  (it always went to the first one).

- **Every coding agent's models, everywhere you pick one.** Room agents and the room's routing
  offer the models of each coding agent the machine can run, as it lists them itself (Codex's
  were missing, and a Claude model picked for an agent on Codex was silently ignored). One room
  can mix Claude and Codex agents; pi and opencode now run the model and effort picked too.
- **Agents can ask for each other.** A room agent or tab that `@`-mentions another agent asks you
  to let it take a turn on that message; it runs once you approve, and each further step asks
  again.
- **Reach from web.** The home's panel (Machines → the home) opens jin at an address of yours:
  type the domain name, and jin's web app is put on the home, answering only that name, on its
  loopback, for the tunnel or proxy you point at it. It is updated with jin there, and goes when
  the home moves. jin's sign-in is always asked for there, even by a proxy that says `localhost`.
- **Signing in from another device takes a password too**, with the authenticator's code (a
  recovery code stands in for the code, not the password).
- **The sign-in is claimed on localhost only.** The password and the authenticator are set on
  the home's own claim page, which answers only on localhost: jin forwards the home's web app to
  this Mac, and **Claim** opens it with a link that works once, for 15 minutes. The new
  authenticator counts only once a code from it is typed there. Nobody at the public address,
  signed in or not, can set it up or change it. Wrong passwords lock out only the place they came from, so a stranger
  guessing at your address cannot lock you out; wrong codes after the right password still lock
  every device. Each signed-in device can be signed out on its own.
- **Routing settings.** The room's side panel says how a message that names nobody is routed, and
  sets it up: on or off, the model that picks (in fast mode
  where it has one), and your own rules for who takes what.
- **The room's agents collapse to a rail**, as the sidebar does.
- **Fixed: a machine's sign-in check could freeze its page.** The page waited for the check, and
  nothing else on it worked until the machine had answered. A Claude Code there from before
  `claude auth` made that worse (it ran the question as a prompt) and never showed as signed in;
  its row now offers an update.

- **Moving the home moves everything.** Making a machine jin's home moves what the home holds
  from where it is now (the old home, not just this Mac): every chat, with Claude's memory of
  it, approvals, the desk, docs, long-term memory, and the settings behind the desk (Composio,
  the GitHub watch, Slack threads, event hooks, notifications, skills). The old home stops
  running the desk first, even after a restart; if moving fails, it keeps the home. The new home
  must be signed in to Claude Code and gh (it is refused until then); Composio events wait until
  you sign in there, and catch up. **Stop** brings everything back to this machine. The machine
  page says what moved. Machines jin sets up no longer run a desk of their own, and the home
  always shows in the sidebar, workspace or not.
- **Port forwarding.** A remote machine's page lists its forwarded ports (`localhost:3000 →
  d-jin:3000`), each with Open. **Forward** offers what listens on the machine (with its process
  and folder, e.g. `next-server · apollo`) in one click, or any port by number, optionally to
  another port here and with a name. The same port here when free, else the next free one; only
  this machine can reach it (loopback). Each forward is its own ssh connection, reopened when it
  drops and whenever jin starts; one that is down says why.
- **Workspaces on a machine's page.** The main column lists the machine's workspaces and git
  repos (name, kind, path); picking one manages it in the side panel: where it is, its repos with
  their branches, and **Stop using it** (two clicks; its files stay, and jin refuses while it has
  open tasks). **Add** opens adding one in the side panel: what jin found on the machine,
  installing or cloning one (an install already in use is not offered), or a path. Same on this
  machine and remote ones.
- **Only what involves you.** The desk and notifications now keep, per app: GitHub, your PRs,
  PRs you were asked to review yourself (not only your team) or have reviewed, and comments that
  mention you; Slack, DMs, mentions, and replies in threads you started, wrote in or were
  mentioned in (jin finds your threads of the last two weeks through Slack search, then follows
  along); Notion, comments on your pages, in discussions you wrote in or were tagged in, or
  tagging you; Linear, issues assigned to you, opened by you, mentioning you or that you follow.
  What a task follows still lands under the task, without a notification. Once, what came in
  before goes: chatter is dismissed, and Notion comments that do not involve you move to
  **Probably done**. The notification settings list the new kinds.
- **The desk triages.** A small model reads each new item and says how soon it needs you (now,
  today, later, or ignore), how bad it is to miss, what it asks of you, and whether it is work or
  personal, with a reason. The desk shows **Needs you now** first, then a group per task (any
  thread, PR or issue a task follows lands in it), then **Work** and **Personal**, most pressing
  first. Each group folds **Low priority** away. A row jin thinks belongs to a task offers to link
  it.
- **Read is not done.** jin checks your Slack read marker: a message you read that was only for
  your information is cleared; a DM or mention you read is marked read and stays. Items waiting
  a while (or read) are checked against what happened since (replies, yours included, and later
  events); if the ask was handled, the item moves to **Probably done** with why, one click from
  reopening.
- **Memory.** The journal becomes jin's memory: one table, where a task's journal and its
  long-term memory are the same rows. Room agents now keep the task's journal with its tabs, and
  every agent in a task reads all of it. When a task is merged, or you **Wrap up** any task from
  its menu, jin keeps what it learned that no record holds: decisions with their reasons and
  facts nobody wrote down (work done stays in commits and PRs, and what threads and issues say
  stays there), plus a one- or two-line summary that points to the task's records by id; agents
  never promote. Long-term
  memory lives on the home, scoped by workspace. Each task starts with what earlier tasks kept
  that bears on it (picked by a small model, shown under "From earlier tasks" in its graph),
  and agents search the rest with `memory_search`. A **Memory** page (machine menu) lists,
  searches, rewords and forgets what was kept. Replaced and dropped journal entries stay, marked.
- **A task's decisions as a graph, and going back on them.** Journal rows are numbered, name what
  they rest on, and gain two kinds: milestones and pivots. The **Graph** tab shows them by
  concern over time, with what was replaced and what to revisit because of it. Every row is a
  checkpoint of the task's code, uncommitted files included: you or an agent can start a new path
  from an earlier row, keeping the files or putting them back as they were (an agent asks you
  first). Nothing is lost: the rows after it stay, marked as left behind, and the files are pinned
  before they go back.
- **Tag context in a task's room.** `@` in the room offers, besides the agents, the task's PRs,
  issues and tasks, jin docs and the files in its worktree. Your message shows what you tagged
  (chips open the file, doc or PR), and the agents are handed it: a doc's text, a file's path, a
  PR's or issue's live state.
- **Fix: a task with several repos was cleaned up when the PRs it knew of merged,** even if
  another repo still had work outside a PR (its PR not opened yet). It now stays open, and jin
  tells you which repo holds it, until that work is in a merged PR too.
- **Faster pages.** The desk shows at once (a cold desk took ~3.7 s waiting on the check of
  Claude's connectors; that notice now streams in after), and Live no longer waits on three
  Composio CLI calls per visit (576 ms → 41 ms: the last reading is served, refreshed behind).
- **Room agents have animated globs as pictures**, each in its own colours and shape, moving
  faster while the agent works. All of a room's globs share one WebGL canvas.
- **Rename a room** from its tab's menu (or double-click the tab); naming it "Room" again drops
  the name.
- **Settings forms for Codex, pi and opencode**, like Claude Code's, in a machine's side
  panel: model, sandbox and approvals, MCP servers and trusted projects for Codex
  (`config.toml`); model, tools, resources, compaction and retries for pi (`settings.json`);
  model, permission rules, MCP servers and instructions for opencode 2 (`opencode.json(c)`).
  The whole file is there as text too. A save from the forms changes only the keys you
  changed (Codex writes its own TOML), so comments and everything else stay; it is refused
  if the file changed since you opened it, and keeps the previous file as `.jin-backup`.
- **Coding agents live on each machine's page.** Machines → a machine (this one included,
  laid out like a remote machine) has a Coding agent card with a tab per harness; the picked
  one opens in the side panel with its version, a "Use for new sessions" button and its
  settings (Claude Code's editor, or where the others keep theirs). The machine and the side
  panel scroll on their own, and a machine's facts become rows in a narrow column. The Claude
  Code entry is gone from the settings menu (`/claude` redirects).
- **Every agent shows its version**, Claude Code and Codex included.
- **The dev app's machines run a dev jin.** With `machines:` in the dev home's config, a
  machine added there gets its own jin (home, port, service) beside the real one, copied from
  the working tree.
- **Fix: a long sign-in description pushed the Sign in buttons out of the card.**
- **Fix: saving Claude Code's settings showed no "Saved" and did not reload the file.**

- **opencode 2.** jin's opencode support moves to opencode 2 (and only 2): its plugin uses
  the new plugin API, tabs and chats run `--standalone` so jin's plugin is the one checking
  tool calls, a push or message in a tab asks in opencode's own prompt showing the call, and
  jin's tools appear directly. opencode 1 is refused.

- **Fix: jin refuses pi or opencode at a version it has not checked.** opencode 2 changed its
  plugin system, so jin's plugin did not load there and an opencode tab or chat would have run
  unchecked (no one had picked it yet). Each agent now declares the versions jin has checked
  (pi 1.x, opencode 1.x); another version is refused as a machine's agent and for new tabs and
  chats, and the agent picker says why.

- **pi and opencode on a machine's Sign-ins card.** Each shows the providers it holds a
  credential for; opencode signs in there with ChatGPT (a device code), and pi's row says to
  run `/login` in a pi tab, the only way pi signs in.

- **opencode as a machine's agent.** Pick opencode and its tabs, task chats and agent rooms
  run opencode (its own models and sign-ins). jin's plugin, passed per launch, checks every
  tool call: a tab sets every tool to ask and answers what jin allows, so a push or message
  shows opencode's own prompt; a chat or room waits on jin's approvals.

- **pi as a machine's agent.** Pick pi for a machine and its terminal tabs, task chats and
  agent rooms run pi (with its own models and sign-ins). jin's pi extension checks every
  tool call and pi waits for the answer: a tab asks in pi's own prompt, a chat or room in
  jin's approvals; a read-only room agent's edits are refused.
- **Fix: `git -C <dir> push` (and other git options before the subcommand) now asks first**,
  like `git push`, for every agent.

- **Codex as a machine's agent.** Settings → Claude Code (or a machine's card) picks the
  coding agent new sessions start: Claude Code or Codex, each with its own setup and sign-in
  there. A Codex tab gets jin's hooks (trusted through Codex's app-server before it starts,
  or it does not start), the task's rules and jin's journal tools; deploys and jin's secrets
  are denied, and outward actions wait for your approval in Codex's sandbox prompt. A task's
  chats and agent rooms run on Codex too (through its app-server, approvals in jin, jin's
  tools through a bridge); jin's chat, desks and doc chats stay on Claude. A machine's
  Sign-ins card signs in to Codex with a device code.

- **A repo as a workspace.** The git provider takes one clone as well as a folder of them.
  Setup (and a machine's Workspace card) clones a repo you name (`owner/repo` or a git URL)
  into `~/repos/<name>` and uses it, next to any workspace already there; tasks are worktrees
  beside the clone.

## 0.1.0 (2026-11-22)

The first tagged version of jin: a single-user orchestrator that catches you up, helps you
prioritise and runs coding agents in your workspace, on your Mac and on machines you reach
over SSH.

### What is in it

- **Tasks.** Worktrees per task from a workspace provider (`cws` or plain `git`): changes,
  pull-request reviews and scratch tasks you throw away whole. Each task has Claude Code and
  shell terminals that survive restarts, files, docs, PR badges and an activity panel.
- **Agent rooms.** A Room tab per task where preset or custom roles (design, engineering,
  review, …) answer your @-mentions: readers in parallel, writers in turn, each seeing the
  others' final messages and the room since its last turn. A task starts with a Claude
  session or a room; plain sessions stay available next to it.
- **jin's chat and desks.** Agent SDK chats that list machines and tasks, catch you up and
  start work; desks over GitHub and, through Composio, Slack, Gmail, Linear and Notion.
- **Policy and approvals.** Outward actions ask first; agents cannot reach jin's credentials,
  database, SSH keys or approvals; outside content is treated as data.
- **Machines and a home.** Add any SSH host; jin installs itself there, tunnels to it, and can
  make one machine the always-on hub for chats, the feed and approvals.
- **Pluggable boundaries.** Workspace providers and issue trackers (`linear`, `github`,
  `none`) are contracts, with composio-workspace as one provider among them.
- **Failure handling.** Failed actions show the real reason; background failures collect in
  Settings → Problems; interrupted jobs and room turns resume or say they stopped.
- **Desktop app.** A macOS window with its own title bar, a collapsible sidebar, tabs with
  ⌘T/⌘W/⌘1–9 and a Dock badge for what waits on you.
- **Checks.** `bun run check` (types, daemon tests, the black-box acceptance suite and WebKit
  smoke checks) runs on every push.

Versions now come from `git describe`: a deploy of this tag reports `v0.1.0`, later commits
`v0.1.0-<n>-g<commit>`.

### Known limitations

Summarised from [docs/limitations.md](docs/limitations.md), which has the details:

- Single user; macOS for the app.
- Agents are held by guardrails, not a sandbox (read-only room agents included).
- Room agents run only on your @-mentions; long rooms are not summarised yet.
- Event sources (feed and desks) come through Composio only.
- Linear issue links appear once jin has seen one Linear URL since it last started.
- Opening jin by a Tailscale name lacks terminals and live chats; use an SSH tunnel.
- Some failures still fall back quietly instead of reaching Problems.
