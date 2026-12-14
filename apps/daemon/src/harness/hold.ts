/** How long a turn waits on background work alone (a test run, a build) before it gives up and ends it (JIN_BACKGROUND_WAIT_MIN). */
export const BACKGROUND_WAIT_MS = Math.max(1, Number(process.env.JIN_BACKGROUND_WAIT_MIN) || 30) * 60_000;
/** Once that work settles: how long the agent has to start again before the turn ends anyway. */
export const BACKGROUND_GRACE_MS = 60_000;

export interface BackgroundTask {
  id: string;
  description: string;
  type: string;
}

/**
 * When an agent's input stream may close, as Claude Code in a terminal would see it: not while it
 * has background work going (a test run, a build, a watcher, a background subagent). Closing the
 * stream ends its process, and that work with it; left open, the agent is woken when the work
 * settles and answers again. So the turn ends when every message sent has had its answer and no
 * background work is live, with two limits: a wait on background work alone gives up after
 * `waitMs` (a dev server would otherwise hold the turn forever), and when that work settles but
 * the agent does not start again within `graceMs`, the turn ends anyway.
 */
export class TurnHold {
  private tasks: BackgroundTask[] = [];
  /** Every message sent has had its answer, and none is queued. */
  private answered = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private over = false;

  constructor(
    private opts: {
      close: () => void;
      /** The agent waits on background work alone: these tasks (and again whenever the set changes). */
      onWaiting?: (tasks: BackgroundTask[]) => void;
      /** It waited too long: the turn ends, and these tasks with it. */
      onGiveUp?: (tasks: BackgroundTask[]) => void;
      waitMs: number;
      graceMs: number;
    },
  ) {}

  /** The live background tasks, replacing the last set (the SDK's level signal). */
  background(tasks: BackgroundTask[]) {
    if (this.over) return;
    this.tasks = tasks;
    if (!this.answered) return;
    if (tasks.length) {
      this.opts.onWaiting?.(tasks);
      this.arm(this.opts.waitMs, true);
    }
    // Settled: the agent is woken with the result; if it does not start again soon, the turn ends.
    else this.arm(this.opts.graceMs, false);
  }

  /** The agent is working again (it wrote, or called a tool): not waiting any more. */
  activity() {
    if (this.over) return;
    this.answered = false;
    this.disarm();
  }

  /** An answer came. `settled`: every message sent has had one and none is queued. */
  result(settled: boolean) {
    if (this.over) return;
    this.answered = settled;
    if (!settled) return this.disarm();
    if (!this.tasks.length) return this.end();
    this.opts.onWaiting?.(this.tasks);
    this.arm(this.opts.waitMs, true);
  }

  /** The turn ends now (a failure, a stop, the stream's end). */
  end() {
    if (this.over) return;
    this.over = true;
    this.disarm();
    this.opts.close();
  }

  get waitingOn(): BackgroundTask[] {
    return this.answered ? this.tasks : [];
  }

  private arm(ms: number, givingUp: boolean) {
    this.disarm();
    this.timer = setTimeout(() => {
      if (givingUp) this.opts.onGiveUp?.(this.tasks);
      this.end();
    }, ms);
  }

  private disarm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
