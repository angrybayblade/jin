"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { deleteSkill, getSkill, saveSkill } from "@/lib/actions";
import type { Skill, SkillsStatus } from "@/lib/daemon";

const TEMPLATE = `---
description: What this skill does, and when Claude should use it
---

# Steps

1. …
`;

const parseTags = (t: string) => [...new Set(t.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];

/** Which kinds of task get a skill with these tags. */
function goesTo(tags: string[], s: SkillsStatus): string {
  if (tags.includes(s.everyTask)) return "every task";
  const kinds = Object.entries(s.taskTags)
    .filter(([, want]) => want.some((t) => tags.includes(t)))
    .map(([k]) => (k === "review" ? "review tasks" : `${k} tasks`));
  return kinds.length ? kinds.join(", ") : "no task yet";
}

/** One skill in the side panel: its tags, where it goes, and its SKILL.md to edit. A new one when `skill` is absent. */
function SkillPanel({ skill, s, onSaved, onGone }: { skill?: Skill; s: SkillsStatus; onSaved: (name: string) => void; onGone: () => void }) {
  const [name, setName] = useState("");
  const [tags, setTags] = useState((skill?.tags ?? []).join(", "));
  const [body, setBody] = useState<string | null>(skill ? null : TEMPLATE);
  const [loaded, setLoaded] = useState<string | null>(skill ? null : TEMPLATE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  // Read once per skill (a refresh after saving hands a new object for the same skill).
  const skillName = skill?.name;
  useEffect(() => {
    if (!skillName) return;
    let live = true;
    void getSkill(skillName).then((r) => {
      if (!live) return;
      if ("error" in r) return setError(r.error);
      setBody(r.body);
      setLoaded(r.body);
    });
    return () => {
      live = false;
    };
  }, [skillName]);
  const current = parseTags(tags);
  const changed = body !== loaded || current.join(",") !== (skill?.tags ?? []).join(",");
  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await saveSkill(skill?.name ?? name.trim(), { tags: current, ...(body !== null ? { body } : {}) });
    setBusy(false);
    if ("error" in r) return setError(r.error);
    setLoaded(body);
    onSaved(r.name);
  };
  const remove = async () => {
    if (!skill) return;
    if (!armed) return setArmed(true);
    const r = await deleteSkill(skill.name);
    if ("error" in r) setError(r.error);
    else onGone();
  };
  return (
    <SidePanel
      title={skill ? `/jin:${skill.name}` : "New skill"}
      meta={skill ? `goes to ${goesTo(skill.tags, s)}` : "a SKILL.md handed to the tasks its tags name"}
      actions={
        skill && (
          <button type="button" className={`button small quiet icon-only ${armed ? "is-armed" : ""}`} onClick={() => void remove()} title={armed ? "Click again to delete this skill" : "Delete this skill"} aria-label="Delete this skill">
            <Trash2 size={13} />
          </button>
        )
      }
    >
      {armed && <p className="machine-notice is-danger">Click the bin again to delete /jin:{skill?.name}. Tasks open now keep it until their next Claude Code tab.</p>}
      <section className="md-card hook-card">
        <div className="md-card-body hook-form">
          <div className="field-row">
            {!skill && (
              <label className="field">
                <span>Name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="pr-review-deep" />
              </label>
            )}
            <label className="field">
              <span>Tags (comma or space separated)</span>
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="pr-review" />
            </label>
          </div>
          <p className="meta">Goes to {goesTo(current, s)}.</p>
          <label className="field">
            <span>SKILL.md</span>
            {body === null && !error ? <p className="meta">Reading it…</p> : <textarea className="mono skill-editor" rows={16} spellCheck={false} value={body ?? ""} onChange={(e) => setBody(e.target.value)} />}
          </label>
          {error && <p className="machine-error">{error}</p>}
          <div className="hook-actions">
            <span className="hook-spacer" />
            {(changed || !skill) && (
              <button type="button" className="button quiet small" onClick={() => (skill ? (setBody(loaded), setTags(skill.tags.join(", "))) : onGone())}>
                {skill ? "Undo changes" : "Cancel"}
              </button>
            )}
            <button type="button" className="button small primary" disabled={busy || (skill ? !changed : !name.trim())} onClick={() => void save()}>
              {busy ? "Saving…" : skill ? "Save" : "Add skill"}
            </button>
          </div>
        </div>
      </section>
    </SidePanel>
  );
}

type Picked = { kind: "skill"; name: string } | { kind: "new" } | null;

export function SkillsPage({ initial, home }: { initial: SkillsStatus; home: string }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked>(null);
  const s = initial;
  const skill = picked?.kind === "skill" ? s.skills.find((k) => k.name === picked.name) : undefined;
  const side =
    picked?.kind === "new" ? (
      <SkillPanel key="new" s={s} onSaved={(name) => (router.refresh(), setPicked({ kind: "skill", name }))} onGone={() => setPicked(null)} />
    ) : skill ? (
      <SkillPanel key={skill.name} skill={skill} s={s} onSaved={() => router.refresh()} onGone={() => (setPicked(null), router.refresh())} />
    ) : (
      <SidePanel title="About skills" meta="your skills, by tag, handed to tasks">
        <div className="side-about">
          <p className="meta">
            A task&apos;s Claude Code gets the skills tagged for its kind:{" "}
            {Object.entries(s.taskTags)
              .map(([k, t]) => `${k} tasks ← ${t.join(", ")}`)
              .join("; ")}
            ; and <span className="mono">{s.everyTask}</span> goes to all.
          </p>
          <p className="meta">They show as /jin:&lt;name&gt; and start with the next Claude Code tab of a task. Pick a skill to edit its SKILL.md, or add one.</p>
        </div>
      </SidePanel>
    );
  return (
    <SettingsPage
      title="Skills"
      meta={<>your skills, by tag, handed to tasks · on {home}</>}
      side={side}
      actions={
        <button type="button" className={`button small ${picked?.kind === "new" ? "is-picked" : ""}`} onClick={() => setPicked({ kind: "new" })}>
          <Plus size={13} /> New skill
        </button>
      }
    >
      <PickCard
        title="Skills"
        meta={s.skills.length ? `${s.skills.length}` : undefined}
        empty={
          <button type="button" className="ws-empty" onClick={() => setPicked({ kind: "new" })}>
            No skills yet. Add one: a SKILL.md handed to the tasks its tags name.
          </button>
        }
      >
        {s.skills.map((k) => (
          <PickRow
            key={k.name}
            picked={skill?.name === k.name}
            onPick={() => setPicked({ kind: "skill", name: k.name })}
            name={`/jin:${k.name}`}
            detail={k.description || "—"}
            trail={
              k.tags.length > 0 && (
                <span className="skill-tags pick-trail">
                  {k.tags.map((t) => (
                    <span key={t} className="skill-tag">
                      {t}
                    </span>
                  ))}
                </span>
              )
            }
          />
        ))}
      </PickCard>
    </SettingsPage>
  );
}
