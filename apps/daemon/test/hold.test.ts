import { expect, test } from "bun:test";
import { TurnHold } from "../src/harness/hold";

const make = (waitMs = 60, graceMs = 30) => {
  const log: string[] = [];
  const hold = new TurnHold({
    close: () => log.push("close"),
    onWaiting: (t) => log.push(`waiting ${t.map((x) => x.id).join(",")}`),
    onGiveUp: (t) => log.push(`gave up ${t.map((x) => x.id).join(",")}`),
    waitMs,
    graceMs,
  });
  return { hold, log };
};
const task = (id: string) => ({ id, description: `task ${id}`, type: "local_bash" });

test("with nothing in the background, the stream closes once every message has its answer", () => {
  const { hold, log } = make();
  hold.result(false);
  expect(log).toEqual([]);
  hold.result(true);
  expect(log).toEqual(["close"]);
  hold.result(true);
  expect(log).toEqual(["close"]);
});

test("background work keeps it open; the agent is woken, answers, and then it closes", async () => {
  const { hold, log } = make();
  hold.background([task("a")]);
  hold.result(true);
  expect(log).toEqual(["waiting a"]);
  expect(hold.waitingOn.map((t) => t.id)).toEqual(["a"]);
  hold.background([]);
  hold.activity();
  await Bun.sleep(50);
  expect(log).toEqual(["waiting a"]);
  hold.result(true);
  expect(log).toEqual(["waiting a", "close"]);
});

test("a wait on background work alone gives up; work that settles without the agent starting again ends the turn after the grace", async () => {
  const one = make(20, 500);
  one.hold.background([task("server")]);
  one.hold.result(true);
  await Bun.sleep(40);
  expect(one.log).toEqual(["waiting server", "gave up server", "close"]);

  const two = make(500, 20);
  two.hold.background([task("t")]);
  two.hold.result(true);
  two.hold.background([]);
  await Bun.sleep(40);
  expect(two.log).toEqual(["waiting t", "close"]);
});

test("ending is once: a failure or a stop closes at once, and nothing after it counts", () => {
  const { hold, log } = make();
  hold.background([task("a")]);
  hold.end();
  hold.result(true);
  hold.background([]);
  expect(log).toEqual(["close"]);
});
