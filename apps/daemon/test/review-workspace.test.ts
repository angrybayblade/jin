import { expect, test } from "bun:test";
import { startReview } from "../src/reviews";

test("a review goes to the workspace that has the PR's repo, unless one is given", async () => {
  const started: string[] = [];
  const deps = {
    tasks: {
      workspaceIds: () => ["first", "second"],
      adapter: (w: string) => ({ repos: async () => (w === "first" ? [{ name: "api", github: "acme/api" }] : [{ name: "lib", github: "libco/lib" }]) }),
      list: () => [],
    },
    jobs: { start: async (w: string, spec: { prs: string[] }) => (started.push(`${w} ${spec.prs.join(",")}`), { id: "j", taskId: "REV-1" }) },
  } as never;
  await startReview(deps, ["https://github.com/libco/lib/pull/3"]);
  await startReview(deps, ["api#9"]);
  expect(started).toEqual(["second lib#3", "first api#9"]);
  // None has it: the default workspace's answer.
  await expect(startReview(deps, ["https://github.com/other/x/pull/1"])).rejects.toThrow("other/x is not a repo of first");
  // Given: only that one.
  await expect(startReview(deps, ["api#9"], { workspace: "second" })).rejects.toThrow("api is not a repo of second");
});
