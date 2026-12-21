# Workspace bridges

A workspace is where jin's coding agents work: its repos, and its tasks (a folder per task,
with a checkout of each repo it works in). jin has two kinds built in: a git repo (or a folder
of them) and a composio workspace. A **bridge** teaches jin another kind, without changing jin.

A bridge is a program. jin runs it once for each thing it needs to know or do:

| Command | Required | What it does | Reply |
| --- | --- | --- | --- |
| `repos` | yes | Lists the workspace's repos | `{ "repos": [Repo] }` |
| `tasks` | yes | Lists the workspace's tasks, including ones made without jin | `{ "tasks": [Task] }` |
| `start` | yes | Makes a task: its folder and a checkout of each repo | `{ "root": "...", "dirs"?: {...} }` |
| `remove` | yes | Removes a task | `{}` |
| `describe` | no | Says what kind of workspace this is: its name, the kinds of task, the tracker | `Describe` |
| `brief` | no | Says what an agent in a task should know about the workspace | `Brief` |

The shapes are in [`src/protocol.ts`](src/protocol.ts), the reference for the protocol.

## Writing one

In TypeScript, `runBridge` does the protocol for you:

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

[`examples/folders.ts`](examples/folders.ts) is a whole bridge: a folder of plain folders,
where each task gets a copy of the ones it works in.

Any other language works too. Read the JSON request on stdin and write the JSON reply on
stdout. Exit 64 for a command the bridge does not have.

## Using one

Put it, or a link to it, in jin's bridges folder, and make it executable:

```sh
mkdir -p ~/.jin/bridges
ln -s "$PWD/examples/folders.ts" ~/.jin/bridges/folders
```

The file's name is the kind's id. Use lowercase letters, digits and `-`, and don't use `cws` or
`git`, which are built in. The kind is then offered when you add a workspace: on a machine's
page, give the workspace's path and pick the kind.

The workspace's config then says `adapter: <name>`. A remote machine needs the bridge in its
own `~/.jin/bridges`.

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

- **Errors.** When a command fails, reply `{"error": "what went wrong"}` and exit non-zero.
  Without that, jin shows the end of stderr. The message reaches the user, so say what to do.
- **Time limits.** `describe`, `repos`, `tasks` and `brief` must answer within 15 seconds. `start`
  and `remove` have no limit.
- **The task list.** jin asks for `tasks` again every few seconds while it is looking at them,
  and at once after `start` or `remove`. A task you make with your own tooling shows up shortly
  after.
- **What jin fills in.** A task's id must be letters, digits, `.`, `_` and `-`, and its root an
  absolute path. jin leaves out any task without them and says so under Problems. jin fills in
  the rest when you leave it out:
  - `dirs`: each repo at `<root>/<repo>`
  - `slug`: the id
  - `kind`: `change`
  - `createdAt`: when jin first saw the task
- **Numbering.** jin gives review and scratch tasks their ids (REV- and EXP-`<month><day><n>`),
  so `start` always receives one.
- **Without `brief`,** the agent is told where it starts and that the workspace is readable for
  reference.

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
  jin won't use a bridge that is newer than it is, and it says so under Problems.

## Not in version 1

A bridge can't yet:
- install its workspaces or find them on a machine
- add command-line tools to a machine's setup
- add its own approval rules for agents

Each of these can be added as an optional `describe` field without breaking existing bridges.
