# Workspace bridges

A workspace is where jin's coding agents work: its **repos**, and its **tasks** (a folder per
task, with a checkout of each repo the task works in). jin has two kinds built in:

- `git`: one git clone, or a folder of clones (submodules included)
- `cws`: a composio workspace

A **bridge** teaches jin another kind, without changing jin. It is a program, in any language,
that jin runs once for each thing it needs to know or do. This package has the protocol's
types, a small TypeScript helper (`runBridge`) and an example.

- [How it fits](#how-it-fits)
- [Try the example](#try-the-example)
- [Writing one in TypeScript](#writing-one-in-typescript)
- [Writing one in any language](#writing-one-in-any-language)
- [Commands](#commands)
- [Using one](#using-one)
- [How jin runs it](#how-jin-runs-it)
- [Testing one by hand](#testing-one-by-hand)
- [When something goes wrong](#when-something-goes-wrong)
- [Versions](#versions)
- [Not in version 1](#not-in-version-1)

## How it fits

```
 jin (apps/daemon)                                   your bridge
┌────────────────────────────────────────┐         ┌──────────────────────────┐
│ tasks, agents, the new-task form       │         │ ~/.jin/bridges/<name>    │
│              │                         │         │                          │
│              ▼                         │  argv   │ knows one kind of        │
│ WorkspaceProvider / WorkspaceAdapter   │ stdin ─▶│ workspace: where its     │
│   ├── git      (built in)              │         │ repos are, how a task    │
│   ├── cws      (built in)              │◀─ stdout│ is made and removed      │
│   └── bridge   (adapters/bridge) ──────┼─────────┤                          │
│        fills in what a bridge leaves   │  exit   │ any language             │
│        out; caches; reports Problems   │         │                          │
└────────────────────────────────────────┘         └──────────────────────────┘
```

- To the rest of jin a bridge is one more provider, like `git` and `cws`. Tasks, agent tabs,
  rooms, reviews and the journal work the same on it.
- The bridge owns the workspace's truth: which repos and tasks there are. jin keeps only its
  own notes about a task (titles, the feed item it came from).
- The daemon imports only this package's **types**. Nothing of the package runs inside jin, so
  jin and a bridge can be updated apart.

## Try the example

[`examples/folders.ts`](examples/folders.ts) is a whole bridge: a folder of plain folders
(no git), where each task gets a copy of the folders it works in, under `.tasks/<id>/`.

1. Link it into jin's bridges folder:

   ```sh
   mkdir -p ~/.jin/bridges
   ln -s "$PWD/examples/folders.ts" ~/.jin/bridges/folders
   ```

2. In jin, open this Mac's page (**Machines**). Under **Workspaces**, click **Add**, give a
   folder that has a few subfolders, and pick the kind **Folders**.
3. **New task** (⌘⇧N) now offers that workspace. Start a change task: its folders are copied,
   and an agent starts in the copy.

## Writing one in TypeScript

`runBridge` does the protocol: it reads the request, calls your function, writes the reply,
lists your optional commands in `describe`, and turns a thrown error into an error reply.

```ts
#!/usr/bin/env bun
import { runBridge } from "@jin/workspace-bridge";

process.exit(
  await runBridge({
    describe: { label: "Acme monorepo" },
    repos: ({ workspace }) => [{ name: "app", path: `${workspace.root}/app` }],
    tasks: ({ workspace }) => readMyTasks(workspace.root),
    start: ({ workspace, task }, say) => {
      say(`making ${task.id}`); // shown live while the task is set up
      return { root: makeMyTask(workspace.root, task) };
    },
    remove: ({ workspace, id }) => removeMyTask(workspace.root, id),
  }),
);
```

- **Only the four required functions.** Leave out `describe` and `brief` and jin uses its
  defaults (see [Commands](#commands)).
- **Errors.** Throw an `Error` with a message the user can act on. It reaches them as is.
- **Progress.** In `start`, call `say(line)` for each step. Don't `console.log` in any command:
  stdout carries the reply.

**Outside this repo.** `@jin/workspace-bridge` is not published. The package has no
dependencies, so either:

- import it by path: `import { runBridge } from "<jin>/packages/workspace-bridge/src";`, or
- build your bridge into one file that needs only Bun, and copy that file where it is needed
  (a remote machine, for example):

  ```sh
  bun build my-bridge.ts --target bun --outfile ~/.jin/bridges/acme
  chmod +x ~/.jin/bridges/acme
  ```

## Writing one in any language

Read one JSON object on stdin, write one JSON object on stdout, and exit 0. Exit 64 for a
command you don't have. This bridge in `sh` (with `jq`) does what the TypeScript example does,
without `describe` or `brief`:

```sh
#!/bin/sh
# Each folder in the workspace is a repo, and a task is a copy of the ones it works in,
# under .tasks/<id>/. jin runs it in the workspace's root.
set -e
req=$(cat)
case "$1" in
  repos)
    find . -mindepth 1 -maxdepth 1 -type d ! -name '.*' | sort | sed 's|^\./||' |
      jq -R --arg root "$PWD" '{name: ., path: "\($root)/\(.)"}' | jq -s '{repos: .}'
    ;;
  tasks)
    cat .tasks/*/task.json 2>/dev/null | jq -s '{tasks: .}'
    ;;
  start)
    id=$(echo "$req" | jq -r .task.id)
    root="$PWD/.tasks/$id"
    mkdir -p "$root"
    for repo in $(echo "$req" | jq -r '.task.repos[]'); do
      echo "copying $repo" >&2   # shown live in jin
      cp -R "$repo" "$root/$repo"
    done
    echo "$req" | jq --arg root "$root" '.task + {root: $root}' > "$root/task.json"
    jq -n --arg root "$root" '{root: $root}'
    ;;
  remove)
    rm -rf ".tasks/$(echo "$req" | jq -r .id)"
    echo '{}'
    ;;
  *) exit 64 ;;   # describe, brief and anything newer: not supported
esac
```

Without `describe`, the kind is named after the file and has change tasks only.

## Commands

| Command | Required | What it does | Reply |
| --- | --- | --- | --- |
| `repos` | yes | Lists the workspace's repos | `{ "repos": [Repo] }` |
| `tasks` | yes | Lists the workspace's tasks, including ones made without jin | `{ "tasks": [Task] }` |
| `start` | yes | Makes a task: its folder and a checkout of each repo | `{ "root": "...", "dirs"?: {...} }` |
| `remove` | yes | Removes a task | `{}` |
| `describe` | no | Says what kind of workspace this is: its name, the kinds of task, the tracker | `Describe` |
| `brief` | no | Says what an agent in a task should know about the workspace | `Brief` |

Every request has `protocol` and `workspace: { id, root }` (`describe` has no workspace). The
command's own fields are below. [`src/protocol.ts`](src/protocol.ts) is the reference: each
field is documented there.

### `repos`

Request: nothing more. Reply:

```json
{ "repos": [
  { "name": "api", "path": "/home/me/acme/api", "branch": "main", "github": "acme/api" }
] }
```

- `name` and `path` (absolute) are required. `name` is letters, digits, `.`, `_` and `-`.
- `branch` is where tasks start (default `main`). `description` is shown in the new-task form.
- `github` (`owner/name`) lets jin match pull requests to the repo, for reviews and for the
  GitHub owners the feed watches.

### `tasks`

Request: nothing more. Reply:

```json
{ "tasks": [
  { "id": "ENG-123", "root": "/home/me/acme/.tasks/ENG-123", "repos": ["api"],
    "slug": "fix login", "kind": "change", "branch": "eng-123-fix-login",
    "createdAt": "2026-12-21T09:00:00Z" }
] }
```

- `id` (letters, digits, `.`, `_`, `-`; up to 80) and `root` (absolute) are required.
- Everything else is optional. See [what jin fills in](#how-jin-runs-it).
- `issue: { tracker, id, url }` ties the task to an issue. Without it, jin ties a change task
  to the issue of the same id when `describe` says `taskIdIsIssue`.
- `prs: [{ repo, number }]` lists a review task's pull requests.

### `start`

Request:

```json
{ "protocol": 1, "workspace": { "id": "acme", "root": "/home/me/acme" },
  "task": { "id": "ENG-123", "kind": "change", "type": "bug", "repos": ["api"], "slug": "fix login" },
  "setup": true }
```

- `task.id` is always given: the user's for a change, jin's numbering for review and scratch.
- `task.prs` (`["api#42"]`) is set for a review.
- `setup: false` means the user asked not to install anything (dependencies, the stack).

Reply: `{ "root": "/abs/task/folder" }`, plus `dirs` when a repo's checkout is not at
`<root>/<repo>`. Write progress lines to stderr. jin shows them live.

`start` must make a task that `tasks` then lists, with the same id.

### `remove`

Request: `{ ..., "id": "ENG-123", "discard": false }`. `discard: true` is a scratch task
thrown away whole: drop its uncommitted changes and branches too. Reply: `{}`.

### `describe` (optional)

Request: `{ "protocol": 1 }`. Reply, every field optional:

```json
{ "protocol": 1,
  "label": "Acme monorepo",
  "description": "the acme repos, with a task per issue",
  "commands": ["brief"],
  "taskKinds": [
    { "id": "change", "label": "Change", "autoId": false, "idHint": "ENG-123", "idIsIssue": true,
      "types": ["feature", "bug"] },
    { "id": "review", "label": "Review", "autoId": true, "prs": true },
    { "id": "scratch", "label": "Scratch", "autoId": true }
  ],
  "tracker": "linear",
  "taskIdIsIssue": true }
```

- `taskKinds` decides what the new-task form offers. Default: change only. A kind jin does not
  know is left out.
- `commands` lists the optional commands the bridge has. jin calls `brief` only when it is
  listed. (`runBridge` fills this in.)
- `tracker` is the workspace's issue tracker unless its config says otherwise: `linear`,
  `github` or `none`.
- `taskIdIsIssue`: a change task's id is its issue's id (`ENG-123`), so jin links the two.
  A kind's `idIsIssue` makes the form ask for the issue's id, with the tracker's hint.
- jin reads `describe` once, and again only when the bridge's file changes.

### `brief` (optional)

Request: `{ ..., "task": { "id", "kind", "root", "repos" } }`. Reply:

```json
{ "start": "You start in the task's folder: one checkout per repo.",
  "readable": "The rest of /home/me/acme is readable; change only this task's folder.",
  "setup": "Run `make dev` in a repo to bring its stack up.",
  "rules": ["Every change needs a migration test."],
  "notes": "TASK.md" }
```

Each field is a sentence or a few. jin puts its own rules around them. jin asks once per task
and keeps the answer. Without `brief`, the agent is told where it starts and that the
workspace is readable for reference.

## Using one

Put the bridge, or a link to it, in jin's bridges folder, and make it executable:

```sh
cp my-bridge ~/.jin/bridges/acme && chmod +x ~/.jin/bridges/acme
```

- **The file's name is the kind's id.** Use lowercase letters, digits and `-` (up to 40). Don't
  use `cws` or `git`: those are built in, and a bridge with their name is not used.
- **Add a workspace.** On a machine's page, under **Workspaces**, click **Add**, give the
  workspace's path and pick the kind. jin checks the folder by asking the bridge for its
  `repos`.
- **Its config** (`~/.jin/workspaces/<id>.yaml`) then says `adapter: <name>`. Everything else in
  it works as for the built-in kinds ([configuration](../../docs/configuration.md#workspaces)).
- **Remote machines.** A machine runs its own bridges: put the bridge in that machine's
  `~/.jin/bridges` (a development copy's home, when jin's folder there is another one). jin does
  not copy bridges to machines.
- **More than one workspace.** The new-task form then asks which. A review goes to the first
  workspace that has every one of its pull requests' repos.
- **Removing a bridge.** jin leaves out its workspaces, and says so under Problems. Their tasks'
  folders stay on disk.

## How jin runs it

```
<bridge> <command>
  cwd    the workspace's root (your home folder for describe)
  stdin  {"protocol": 1, "workspace": {"id": "...", "root": "/abs/path"}, ...the command's fields}
  env    JIN_BRIDGE_PROTOCOL=1, JIN_WORKSPACE_ID, JIN_WORKSPACE_ROOT
  stdout one JSON object
  stderr free text; for start, each line is shown live as the task's progress
  exit   0 done · 64 not supported · anything else failed
```

A task's life, as jin calls the bridge:

```
 new task ──▶ start ──stderr lines──▶ the task's setup log
                │
                ▼ reply {root}
              tasks (read again at once) ──▶ task listed ──▶ agents work in its root
                                                  ▲
                                   tasks, every few seconds while jin looks
                                                  │
 remove / discard ──▶ remove ──▶ tasks (read again at once) ──▶ task gone
```

- **Errors.** When a command fails, reply `{"error": "what went wrong"}` and exit non-zero.
  Without that, jin shows the end of stderr. The message reaches the user, so say what to do.
- **Time limits.** `describe`, `repos`, `tasks` and `brief` must answer within 15 seconds. `start`
  and `remove` have no limit.
- **The task list.** jin keeps the last list and asks for `tasks` again when it is more than 5
  seconds old and jin is looking at it, and at once after `start` or `remove`. A task you make
  with your own tooling shows up shortly after. Only the first read, when the daemon starts,
  waits for the bridge.
- **What jin fills in.** jin leaves out a task without a valid `id` or an absolute `root`, and
  says so under Problems. It fills in the rest when you leave it out:
  - `repos`: none
  - `dirs`: each repo at `<root>/<repo>`
  - `slug`: the id
  - `kind`: `change`
  - `createdAt`: when jin first saw the task
- **Numbering.** jin gives review and scratch tasks their ids (REV- and EXP-`<month><day><n>`),
  so `start` always receives one.
- **GitHub owners.** When a workspace's config lists none, jin takes them from the `github` of
  its repos.
- **Approvals.** An agent in a bridge's task follows jin's usual rules. A bridge adds none of
  its own yet.

## Testing one by hand

Every command is a pipe, so a shell is enough. Run it in the workspace's root, as jin does:

```sh
cd ~/acme
B=~/.jin/bridges/acme
W='"workspace":{"id":"acme","root":"'"$PWD"'"}'

echo '{"protocol":1}' | $B describe; echo "exit $?"
echo "{\"protocol\":1,$W}" | $B repos
echo "{\"protocol\":1,$W,\"task\":{\"id\":\"T-1\",\"kind\":\"change\",\"repos\":[\"api\"],\"slug\":\"try\"},\"setup\":false}" | $B start
echo "{\"protocol\":1,$W}" | $B tasks
echo "{\"protocol\":1,$W,\"id\":\"T-1\",\"discard\":false}" | $B remove
```

Check that:
- each reply is one JSON object, and nothing else is on stdout
- `tasks` lists the task `start` made, with the same id, and not after `remove`
- an unknown command exits 64

In TypeScript, `runBridge` takes an `io` argument, so a test can call it without a process (see
`apps/daemon/test/bridge.test.ts`).

## When something goes wrong

jin reports a bridge's trouble under **Problems** (the settings menu in the sidebar's footer),
named after the workspace or the bridge.

| Problem says | What to do |
| --- | --- |
| `unknown workspace kind X (... a bridge goes in <home>/bridges/X)` | The bridge is missing or not executable. Put it back, or `chmod +x` it. |
| `X repos failed (1): ...` | The bridge failed. The rest is its `error`, or the end of its stderr. |
| `... failed (timed out)` | A read took over 15 seconds. Cache, or answer from files instead of the network. |
| `replied with something that is not a JSON object` | Something else wrote to stdout. Send logs to stderr. |
| `left out tasks jin cannot use` | Those tasks have no valid id or no absolute root. |
| `not used: X is a kind jin has built in` | Rename the bridge: `git` and `cws` are taken. |
| `speaks protocol N, newer than this jin's` | Update jin. |

## Versions

The protocol is version 1. These rules keep bridges and jin working across versions in both
directions:

- **Unknown fields.** Both sides ignore fields they don't know. New fields are always optional,
  so they don't change the version.
- **Replies.** A reply is always a JSON object, never a bare array, so a field can be added next
  to the data.
- **New commands.** A new command is optional. jin uses it only when `describe` lists it in
  `commands`, and a bridge exits 64 for any command it doesn't know.
- **Breaking changes** raise the version. A bridge says which version it speaks in `describe`.
  jin won't use a bridge that is newer than it is, and it says so under Problems. jin keeps
  speaking the older versions.

What this means when you write one:

- Read only the fields you need, and don't fail on extra ones.
- Exit 64 for any command you don't know, rather than failing.
- Leave out `protocol` in `describe` unless you need a newer version: absent means 1.

## Not in version 1

A bridge can't yet:
- install its workspaces, or find them on a machine (you give the path)
- add command-line tools to a machine's setup
- add its own approval rules for agents
- name its own checks (test commands) for the journal

Each of these can be added as an optional `describe` field or command without breaking
existing bridges.
