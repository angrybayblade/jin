"use client";
import { useEffect, useState } from "react";
import { modelChoices } from "@/lib/actions";
import type { AgentId, Effort, HarnessInfo, ModelChoices, ModelInfo } from "@/lib/daemon";

/**
 * The registry of harnesses (coding agents) and their models, as the daemon keeps it
 * (agents.ts): every view that names or offers either reads it here, so they all show the same.
 */

export const HARNESS_LABEL: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", pi: "pi", opencode: "opencode" };
export const harnessLabel = (id: string | null | undefined) => HARNESS_LABEL[(id ?? "claude") as AgentId] ?? HARNESS_LABEL.claude;

/** Shown until the registry answers, and when it does not: Claude's current models. */
const FALLBACK: ModelChoices = {
  harnesses: [
    {
      id: "claude",
      label: HARNESS_LABEL.claude,
      installed: true,
      version: null,
      problem: null,
      models: [
        { id: "claude-opus-5-5", label: "Opus 5.5" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5" },
        { id: "claude-fable-5-2", label: "Fable 5.2" },
      ],
    },
  ],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  default: { harness: "claude", model: "claude-opus-5-5" },
};

/** Whose registry: the machine this page shows (default), one named, or the home's. */
export type Where = { home?: boolean; machine?: string };

const KEEP = 5 * 60_000;
const loaded = new Map<string, { at: number; list: Promise<ModelChoices> }>();
function load(where: Where): Promise<ModelChoices> {
  const key = where.home ? "home" : `machine:${where.machine ?? window.location.pathname}`;
  const hit = loaded.get(key);
  if (hit && Date.now() - hit.at < KEEP) return hit.list;
  const list = modelChoices(where).catch(() => (loaded.delete(key), FALLBACK));
  loaded.set(key, { at: Date.now(), list });
  return list;
}

/** A machine's registry; `ready` once it answered (or could not). */
export function useHarnesses({ home, machine }: Where = {}): ModelChoices & { ready: boolean } {
  const [state, setState] = useState({ ...FALLBACK, ready: false });
  useEffect(() => {
    let live = true;
    void load({ home, machine }).then((list) => live && setState({ ...list, ready: true }));
    return () => {
      live = false;
    };
  }, [home, machine]);
  return state;
}

/** The harnesses to offer on a machine: installed, at a version jin has checked, and with models (one not signed in has none). */
export const usable = (c: ModelChoices): HarnessInfo[] => c.harnesses.filter((h) => h.installed && !h.problem && h.models.length > 0);

export const findModel = (c: ModelChoices, harness: string | null | undefined, model: string | null | undefined): ModelInfo | undefined => c.harnesses.find((h) => h.id === harness)?.models.find((m) => m.id === model);

/** A model as the user knows it: its listed name, else "Sonnet 5.5" from "claude-sonnet-5-5", else its id. */
export function modelLabel(c: ModelChoices, harness: string | null | undefined, model: string): string {
  const listed = findModel(c, harness, model)?.label;
  if (listed) return listed;
  const m = /^claude-([a-z]+)-(.+)$/.exec(model);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace(/-/g, ".")}` : model;
}

/** The effort levels a model takes: all, unless it says otherwise. */
export const effortsOf = (c: ModelChoices, harness: string | null | undefined, model: string | null | undefined): Effort[] => findModel(c, harness, model)?.efforts ?? c.efforts;

/** Whether what is picked has a fast mode: the model, or with a harness's default, any of its models. */
export const hasFast = (c: ModelChoices, harness: string | null | undefined, model: string | null | undefined): boolean => (model ? Boolean(findModel(c, harness, model)?.fast) : harness === "codex" && Boolean(c.harnesses.find((h) => h.id === harness)?.models.some((m) => m.fast)));
