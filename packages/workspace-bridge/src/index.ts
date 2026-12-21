import { PROTOCOL, UNSUPPORTED, type Brief, type BriefRequest, type Describe, type OptionalCommand, type Repo, type RemoveRequest, type Request, type StartReply, type StartRequest, type Task } from "./protocol";

export * from "./protocol";

type MaybePromise<T> = T | Promise<T>;

/**
 * A workspace bridge, as a TypeScript object: the four things jin needs, and two it can do
 * without. `runBridge` turns it into the program jin runs (see protocol.ts for the wire).
 */
export interface Bridge {
  /** What kind of workspace this is (label, task kinds, tracker). The protocol version and the commands are added for you. */
  describe?: Omit<Describe, "protocol" | "commands">;
  repos(req: Request): MaybePromise<Repo[]>;
  tasks(req: Request): MaybePromise<Task[]>;
  /** Make the task. `say` writes a progress line (shown live in jin). */
  start(req: StartRequest, say: (line: string) => void): MaybePromise<StartReply>;
  remove(req: RemoveRequest): MaybePromise<void>;
  /** What an agent in the task should know about the workspace. Without it, jin writes a plain one. */
  brief?(req: BriefRequest): MaybePromise<Brief>;
}

/** The process's I/O, replaceable for tests. */
export interface Io {
  args: string[];
  stdin(): Promise<string>;
  stdout(text: string): void;
  stderr(text: string): void;
}

const processIo = (): Io => ({
  args: process.argv.slice(2),
  stdin: () => (process.stdin.isTTY ? Promise.resolve("") : Bun.stdin.text()),
  stdout: (t) => void process.stdout.write(t),
  stderr: (t) => void process.stderr.write(t),
});

/**
 * Answer one request from jin, and return the exit code. Use it as the program's main:
 *   process.exit(await runBridge({ repos, tasks, start, remove }))
 */
export async function runBridge(bridge: Bridge, io: Io = processIo()): Promise<number> {
  const command = io.args[0] ?? "";
  const reply = (value: object) => io.stdout(`${JSON.stringify(value)}\n`);
  try {
    const text = (await io.stdin()).trim();
    // The request as jin sent it; each command reads its own fields (unknown ones are ignored).
    const req = (text ? JSON.parse(text) : {}) as Request & Partial<StartRequest & RemoveRequest & BriefRequest>;
    switch (command) {
      case "describe": {
        const commands: OptionalCommand[] = bridge.brief ? ["brief"] : [];
        reply({ ...bridge.describe, protocol: PROTOCOL, commands });
        return 0;
      }
      case "repos":
        reply({ repos: await bridge.repos(req) });
        return 0;
      case "tasks":
        reply({ tasks: await bridge.tasks(req) });
        return 0;
      case "start":
        reply(await bridge.start(req as StartRequest, (line) => io.stderr(`${line}\n`)));
        return 0;
      case "remove":
        await bridge.remove(req as RemoveRequest);
        reply({});
        return 0;
      case "brief":
        if (!bridge.brief) return UNSUPPORTED;
        reply(await bridge.brief(req as BriefRequest));
        return 0;
      default:
        io.stderr(`unknown command "${command}"\n`);
        return UNSUPPORTED;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    reply({ error: message });
    io.stderr(`${message}\n`);
    return 1;
  }
}
