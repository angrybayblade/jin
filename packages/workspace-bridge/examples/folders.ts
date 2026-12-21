#!/usr/bin/env bun
/**
 * An example bridge: a workspace of plain folders (no git). Each folder in the root is a repo,
 * and a task gets a copy of the folders it works in, under <root>/.tasks/<id>/.
 *
 * Try it: link it into jin's bridges folder, then add a workspace of the kind "folders":
 *   ln -s "$PWD/examples/folders.ts" ~/.jin/bridges/folders
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runBridge, type Task } from "../src";

const TASKS = ".tasks";
const tasksDir = (root: string) => join(root, TASKS);

process.exit(
  await runBridge({
    describe: {
      label: "Folders",
      description: "a folder of plain folders; each task gets a copy of the ones it works in",
      taskKinds: [
        { id: "change", label: "Change", autoId: false, idHint: "TASK-1" },
        { id: "scratch", label: "Scratch", autoId: true, note: "A copy to try things in, numbered EXP-<month><day><n>." },
      ],
    },

    repos: ({ workspace }) =>
      readdirSync(workspace.root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => ({ name: d.name, path: join(workspace.root, d.name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),

    tasks: ({ workspace }) => {
      const dir = tasksDir(workspace.root);
      if (!existsSync(dir)) return [];
      return readdirSync(dir).flatMap((id): Task[] => {
        try {
          return [{ ...(JSON.parse(readFileSync(join(dir, id, "task.json"), "utf8")) as Task), root: join(dir, id) }];
        } catch {
          return []; // not a task
        }
      });
    },

    start: ({ workspace, task }, say) => {
      const root = join(tasksDir(workspace.root), task.id);
      if (existsSync(root)) throw new Error(`task ${task.id} already exists`);
      mkdirSync(root, { recursive: true });
      for (const repo of task.repos) {
        if (!existsSync(join(workspace.root, repo))) throw new Error(`${repo} is not a folder of this workspace`);
        say(`copying ${repo}`);
        cpSync(join(workspace.root, repo), join(root, repo), { recursive: true });
      }
      const record: Task = { id: task.id, root, kind: task.kind, repos: task.repos, slug: task.slug || task.id, createdAt: new Date().toISOString() };
      writeFileSync(join(root, "task.json"), `${JSON.stringify(record, null, 2)}\n`);
      say(`task ${task.id} ready at ${root}`);
      return { root };
    },

    remove: ({ workspace, id }) => {
      rmSync(join(tasksDir(workspace.root), id), { recursive: true, force: true });
    },

    brief: ({ task }) => ({
      start: `You start in ${task.root}: a copy of each folder the task works in (${task.repos.join(", ")}).`,
      rules: ["These are copies, not git checkouts: say in your summary which files you changed."],
    }),
  }),
);
