import { expect, test } from "bun:test";
import { MODELS, claudeModel, effortFor } from "../src/models";

test("the composer lists the current models first, then earlier ones still served; no Mythos", () => {
  const ids = MODELS.map((m) => m.id);
  expect(ids.slice(0, 4)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]);
  expect(MODELS.slice(0, 4).every((m) => !m.earlier)).toBe(true);
  expect(MODELS.slice(4).every((m) => m.earlier)).toBe(true);
  expect(ids).toContain("claude-fable-5-1");
  expect(ids.some((id) => id.includes("mythos"))).toBe(false);
  expect(new Set(ids).size).toBe(ids.length);
});

test("a model runs at the nearest effort it takes, and at none when it takes none", () => {
  expect(effortFor("claude-opus-5-5", "xhigh")).toBe("xhigh");
  expect(effortFor("claude-opus-4-6", "xhigh")).toBe("high"); // high and max are as near: the lower
  expect(effortFor("claude-opus-4-6", "max")).toBe("max");
  expect(effortFor("claude-haiku-4-5", "high")).toBeUndefined();
  expect(effortFor("claude-unknown-9", "low")).toBe("low"); // a model jin does not list: as asked
  expect(effortFor("claude-opus-5-5", undefined)).toBeUndefined();
});

test("Claude Code is handed Claude models only; another agent's model leaves it at its default", () => {
  expect(claudeModel("claude-opus-5-5")).toBe("claude-opus-5-5");
  expect(claudeModel("opus")).toBe("opus");
  expect(claudeModel("gpt-5.6-terra")).toBeUndefined();
  expect(claudeModel(undefined)).toBeUndefined();
});
