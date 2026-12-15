"use client";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import type { AgentId, Effort, ModelChoices, ModelInfo, RunChoice, Session } from "@/lib/daemon";
import { effortsOf, harnessLabel, modelLabel, usable, useHarnesses } from "@/lib/harnesses";
import { openContextMenu } from "./ContextMenu";

/**
 * The model and effort a chat runs with, picked in the composer. A chat keeps its own; a new
 * chat starts with the last one picked here (remembered in this browser), else jin's default.
 */

const EFFORT_LABEL: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const LAST = "jin.composer.choice";

type Picked = { model?: string; effort?: Effort };
const remembered = (): Picked => {
  try {
    return JSON.parse(localStorage.getItem(LAST) ?? "{}") as Picked;
  } catch {
    return {};
  }
};
const remember = (c: Picked) => {
  try {
    localStorage.setItem(LAST, JSON.stringify(c));
  } catch {}
};

/** The choice for this chat, and the two buttons to change it. */
export function useModelChoice(session: Session | null) {
  // jin's chats run on the home, on Claude Code; an open chat keeps the harness it started with.
  const list = useHarnesses({ home: true });
  const harness = (session?.harness ?? "claude") as AgentId;
  const [choice, setChoice] = useState<Picked>({});

  // An open chat shows what it runs with; a new one what was picked last.
  useEffect(() => {
    setChoice(session ? { model: session.model ?? undefined, effort: session.effort ?? undefined } : remembered());
  }, [session?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (c: Picked) => {
    const next = { ...choice, ...c };
    setChoice(next);
    remember(next);
  };
  // A model picked for another harness is not this one's: its own default then.
  const picked = choice.model && choice.model.startsWith("claude-") === (harness === "claude") ? choice.model : undefined;
  const model = picked ?? (harness === "claude" ? list.default.model : undefined);
  const label = model ? modelLabel(list, harness, model) : `${harnessLabel(harness)}'s default`;
  const models = list.harnesses.find((h) => h.id === harness)?.models ?? [];

  const open = (e: React.MouseEvent<HTMLButtonElement>, items: ({ label: string; on: boolean; run: () => void } | { divider: true })[]) => {
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.top - 4, preventDefault: () => e.preventDefault() }, items.map((i) => ("divider" in i ? i : { label: i.label, icon: i.on ? Check : undefined, run: i.run })), { above: true });
  };
  const modelItem = (m: ModelInfo) => ({ label: m.label, on: m.id === model, run: () => pick({ model: m.id }) });
  const current = models.filter((m) => !m.earlier);
  const earlier = models.filter((m) => m.earlier);
  // The levels this model takes (all, unless it says otherwise).
  const efforts = effortsOf(list, harness, model);

  const buttons = (
    <div className="model-picker">
      <button
        type="button"
        className="model-button"
        aria-label={`Model: ${label}`}
        onClick={(e) => open(e, [...current.map(modelItem), ...(earlier.length ? [{ divider: true as const }, ...earlier.map(modelItem)] : [])])}
      >
        {label}
        <ChevronDown size={12} />
      </button>
      <button
        type="button"
        className="model-button"
        aria-label={`Effort: ${choice.effort ? EFFORT_LABEL[choice.effort] : "default"}`}
        onClick={(e) =>
          open(e, [
            { label: "Default", on: !choice.effort, run: () => pick({ effort: undefined }) },
            ...efforts.map((x) => ({ label: EFFORT_LABEL[x], on: x === choice.effort, run: () => pick({ effort: x }) })),
          ])
        }
      >
        {choice.effort ? EFFORT_LABEL[choice.effort] : "Default effort"}
        <ChevronDown size={12} />
      </button>
    </div>
  );

  // Sent with each message: the chat keeps it for the ones after.
  return { choice: { harness, model, effort: choice.effort ?? "default" } satisfies RunChoice, buttons };
}

/** Any harness's model, in a form: the registry's, by harness; what is picked is always among them. "" picks none: `none` says what runs then. */
export function ModelSelect({ choices, harness, model, none, disabled, onPick }: { choices: ModelChoices; harness: AgentId | ""; model: string; none: string; disabled?: boolean; onPick: (p: { harness: AgentId | ""; model: string }) => void }) {
  const value = harness ? `${harness} ${model}` : "";
  const groups = usable(choices).flatMap((h) => {
    const options = h.models.map((m) => ({ value: `${h.id} ${m.id}`, label: m.label, earlier: m.earlier }));
    const earlier = options.filter((o) => o.earlier);
    return [
      { label: h.label, options: [{ value: `${h.id} `, label: `${h.label}'s default` }, ...options.filter((o) => !o.earlier)] },
      ...(earlier.length ? [{ label: `${h.label}, earlier models`, options: earlier }] : []),
    ];
  });
  const listed = !value || groups.some((g) => g.options.some((o) => o.value === value));
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const at = e.target.value.indexOf(" ");
        onPick(at < 0 ? { harness: "", model: "" } : { harness: e.target.value.slice(0, at) as AgentId, model: e.target.value.slice(at + 1) });
      }}
    >
      <option value="">{none}</option>
      {!listed && harness && <option value={value}>{model ? `${modelLabel(choices, harness, model)} (${harnessLabel(harness)})` : `${harnessLabel(harness)}'s default`}</option>}
      {groups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
