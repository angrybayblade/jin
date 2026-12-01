"use client";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { usePhonePanel } from "@/lib/phone";

/**
 * A settings-style page (Machines' look): a header with its name, a line on what it is and its
 * actions, then the page. With `side`, two columns as on a machine's page: the main column gives
 * each thing in a line or a row (the overview), and the side panel holds the detail of the one
 * picked there. One frame for every such page.
 */
export function SettingsPage({ title, meta, actions, wide = false, side, children }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; wide?: boolean; side?: ReactNode; children: ReactNode }) {
  return (
    <div className="machines">
      <header className="pane-header">
        <div className="pane-title">
          <span className="pane-name">{title}</span>
          {meta && <span className="meta">{meta}</span>}
        </div>
        {actions}
      </header>
      <div className="machines-body is-single" data-scroll="y">
        <main className="machines-main">
          {side ? (
            <div className="machine-page">
              <article className="machine-detail">{children}</article>
              {side}
            </div>
          ) : (
            <article className={`machine-detail${wide ? " is-wide" : ""}`}>{children}</article>
          )}
        </main>
      </div>
    </div>
  );
}

/** The side panel of a two-column page: the detail of what is picked in the main column. */
export function SidePanel({ title, badge, meta, actions, children }: { title: string; badge?: ReactNode; meta?: string; actions?: ReactNode; children: ReactNode }) {
  // On a phone, the bottom bar's side panel screen.
  usePhonePanel(title);
  return (
    <div className="machine-side-col">
      <aside className="machine-side" aria-label={title}>
        <header className="md-head">
          <div className="md-title">
            <div className="md-name">
              <h2>{title}</h2>
              {badge}
            </div>
            {meta && <span className="meta">{meta}</span>}
          </div>
          {actions && <div className="md-actions">{actions}</div>}
        </header>
        {children}
      </aside>
    </div>
  );
}

/**
 * One row of the main column: its mark, its name, a few words, the chevron. Picking it opens it in
 * the side panel (tinted while it is open there, never outlined). `before` sits outside the row's
 * button, for a control of its own (a switch).
 */
export function PickRow({ picked, onPick, lead, name, detail, trail, before, text = false }: { picked: boolean; onPick: () => void; lead?: ReactNode; name: ReactNode; detail?: ReactNode; trail?: ReactNode; before?: ReactNode; /** The name is a sentence (a memory): it takes the row, the detail after it. */ text?: boolean }) {
  return (
    <li className="pick-item">
      {before}
      <button type="button" className={`pick-row ${text ? "is-text" : ""} ${picked ? "is-picked" : ""}`} onClick={onPick} aria-pressed={picked}>
        {lead}
        <span className="pick-name">{name}</span>
        <span className="pick-detail">{detail}</span>
        {trail}
        <ChevronRight size={13} className="pick-chevron" aria-hidden />
      </button>
    </li>
  );
}

/** A card of rows in the main column: its heading, a line on it, an action, and the rows (or what shows without any). */
export function PickCard({ title, meta, action, empty, children }: { title: ReactNode; meta?: ReactNode; action?: ReactNode; empty?: ReactNode; children?: ReactNode }) {
  const rows = Array.isArray(children) ? children.flat().filter(Boolean).length > 0 : Boolean(children);
  return (
    <section className="md-card">
      <div className="md-card-head is-static">
        <h3>{title}</h3>
        {meta && <span className="meta">{meta}</span>}
        {action && <span className="md-card-action">{action}</span>}
      </div>
      <div className="md-card-body">{rows ? <ul className="pick-list">{children}</ul> : empty}</div>
    </section>
  );
}
