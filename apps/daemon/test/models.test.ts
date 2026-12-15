import { expect, test } from "bun:test";
import { readOpencodeModels } from "../src/opencode-cli";
import { readPiModels } from "../src/pi-cli";
import { MODELS, claudeModel, effortFor, modelFor, readChoice } from "../src/models";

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

test("a model goes only to its own harness", () => {
  expect(modelFor("claude", "gpt-6.2-sol")).toBeUndefined();
  expect(modelFor("codex", "gpt-6.2-sol")).toBe("gpt-6.2-sol");
  expect(modelFor("codex", "claude-opus-5-5")).toBeUndefined();
  expect(modelFor("opencode", "gpt-6.2-sol")).toBeUndefined();
  expect(modelFor("pi", "anthropic/claude-opus-5-5")).toBe("anthropic/claude-opus-5-5");
});

test("a choice names its harness; one of Claude's models may come alone", () => {
  expect(readChoice({ model: "claude-opus-5-5" })).toEqual({ model: "claude-opus-5-5" });
  expect(readChoice({ harness: "codex", model: "gpt-6.2-sol", effort: "max" })).toEqual({ harness: "codex", model: "gpt-6.2-sol", effort: "max" });
  expect(readChoice({ harness: "", model: null })).toEqual({});
  expect(() => readChoice({ model: "gpt-6.2-sol" })).toThrow("name its harness");
  expect(() => readChoice({ harness: "codex", model: "claude-opus-5-5" })).toThrow("not one of Codex's models");
  expect(() => readChoice({ harness: "opencode", model: "--help" })).toThrow("model id");
});

test("pi's and opencode's own lists of models are read, with the efforts they take", () => {
  expect(readPiModels("No models available. Use /login to log into a provider.\n  /docs/providers.md\n")).toEqual([]);
  expect(readPiModels("provider   model          context  max-out  thinking  images\nanthropic  claude-opus-5  1M       64K      yes       yes\ngroq       llama-5        128K     8K       no        no\n")).toEqual([
    { id: "anthropic/claude-opus-5", label: "claude-opus-5 (anthropic)" },
    { id: "groq/llama-5", label: "llama-5 (groq)", efforts: [] },
  ]);
  expect(readOpencodeModels('opencode/big-pickle\n{\n  "name": "Big Pickle",\n  "cost": {\n    "input": 0\n  },\n  "variants": {}\n}\nopenai/gpt-6\n{\n  "name": "GPT-6",\n  "variants": {\n    "minimal": {},\n    "high": {}\n  }\n}\n')).toEqual([
    { id: "opencode/big-pickle", label: "Big Pickle", efforts: [] },
    { id: "openai/gpt-6", label: "GPT-6", efforts: ["high"] },
  ]);
});
