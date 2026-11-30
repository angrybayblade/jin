import { HttpError } from "./http";

/** Effort levels, lowest first; a model that lacks one runs at the nearest it has. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ModelInfo {
  id: string;
  label: string;
  /** An earlier generation, still served: listed after the current ones. */
  earlier?: boolean;
  /** The effort levels it takes, when not all of them (none: it takes no effort). */
  efforts?: readonly Effort[];
}

/**
 * The Claude models a chat or room agent can run with (picked in the composer): the current
 * generation first, then earlier ones Anthropic still serves. Mythos models are left out: only
 * verified organizations can use them.
 */
export const MODELS: readonly ModelInfo[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-fable-5-2", label: "Fable 5.2" },
  // Earlier models, still served.
  { id: "claude-fable-5-1", label: "Fable 5.1", earlier: true },
  { id: "claude-fable-5", label: "Fable 5", earlier: true },
  { id: "claude-opus-5", label: "Opus 5", earlier: true },
  { id: "claude-opus-4-8", label: "Opus 4.8", earlier: true },
  { id: "claude-opus-4-7", label: "Opus 4.7", earlier: true },
  { id: "claude-opus-4-6", label: "Opus 4.6", earlier: true, efforts: ["low", "medium", "high", "max"] },
  { id: "claude-sonnet-5", label: "Sonnet 5", earlier: true },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6", earlier: true, efforts: ["low", "medium", "high", "max"] },
  { id: "claude-haiku-4-5", label: "Haiku 4.5", earlier: true, efforts: [] },
];

/** The model to hand Claude Code: a Claude id or alias, else none (its own default); a Codex or other agent's model is not for it. */
export function claudeModel(model: string | undefined): string | undefined {
  return model && /^(claude-|opus|sonnet|haiku|fable|default$)/.test(model) ? model : undefined;
}

/** The effort to run a model at: the one asked for, else the nearest the model takes (the lower on a tie); none when it takes none. */
export function effortFor(model: string | undefined, effort: Effort | undefined): Effort | undefined {
  if (!effort) return undefined;
  const has = MODELS.find((m) => m.id === model)?.efforts;
  if (!has || has.includes(effort)) return effort;
  if (!has.length) return undefined;
  const at = EFFORTS.indexOf(effort);
  return [...has].sort((a, b) => Math.abs(EFFORTS.indexOf(a) - at) - Math.abs(EFFORTS.indexOf(b) - at) || EFFORTS.indexOf(a) - EFFORTS.indexOf(b))[0];
}

/** A model and effort asked for with a message; unknown ones are refused, absent ones left as they are, effort "default" clears it. */
export function readChoice(b: { model?: unknown; effort?: unknown }): { model?: string; effort?: Effort | null } {
  const out: { model?: string; effort?: Effort | null } = {};
  if (b.model != null && b.model !== "") {
    if (typeof b.model !== "string" || !/^claude-[\w.-]+$/.test(b.model)) throw new HttpError(400, "model must be a Claude model id");
    out.model = b.model;
  }
  if (b.effort === "default") out.effort = null;
  else if (b.effort != null && b.effort !== "") {
    if (!EFFORTS.includes(b.effort as Effort)) throw new HttpError(400, `effort must be one of ${EFFORTS.join(", ")}`);
    out.effort = b.effort as Effort;
  }
  return out;
}
