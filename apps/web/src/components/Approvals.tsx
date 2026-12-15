"use client";
import { ChevronDown } from "lucide-react";
import { useOptimistic, useState, type ReactNode } from "react";
import { decideApproval } from "@/lib/actions";
import type { Approval } from "@/lib/daemon";
import { ActionMark } from "./ThermalMark";

type Asked = Pick<Approval, "reason" | "action">;

/** "`git push` pushes to a remote" -> "Pushes to a remote": the command is shown on its own line. */
export function approvalTitle(a: Asked): string {
  const why = a.reason.replace(/^`[^`]*`\s*/, "").trim() || a.reason;
  return why.charAt(0).toUpperCase() + why.slice(1);
}

export function approvalCommand(a: Asked): string {
  const input = a.action.input;
  if (typeof input.command === "string") return input.command;
  return `${a.action.tool} ${JSON.stringify(input)}`;
}

/**
 * One pending decision, compact: its action mark, its title on one line, the decision and a
 * chevron at the end. Opened, the exact command shows below that line, across the row.
 */
export function ApprovalRow({ id, tool, title, command, what = "command", actions }: { id?: string; tool: string; title: string; command: string; /** What opening the row shows. */ what?: string; actions: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`approval-row${open ? " is-open" : ""}`} data-approval-id={id}>
      <ActionMark tool={tool} />
      <div className="approval-body">
        <div className="approval-title" title={open ? undefined : command}>
          {title}
        </div>
      </div>
      {actions}
      <button type="button" className="approval-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the ${what}`} title={`${open ? "Hide" : "Show"} the ${what}`}>
        <ChevronDown size={14} />
      </button>
      {open && <code className="approval-command">{command}</code>}
    </li>
  );
}

/** Pending decisions, one compact row each (Zero's approval pattern). As a drawer it sits directly above the composer. */
export function Approvals({ approvals: given, drawer = false }: { approvals: Approval[]; drawer?: boolean }) {
  // A decision takes the row away at once; the page's reload after it confirms (or brings it back).
  const [approvals, decided] = useOptimistic(given, (cur: Approval[], id: string) => cur.filter((a) => a.id !== id));
  const decide = async (form: FormData) => {
    decided(String(form.get("approvalId")));
    await decideApproval(form);
  };
  if (!approvals.length) return null;
  return (
    <section className={drawer ? "approvals approval-drawer" : "approvals"} aria-labelledby="approvals-heading">
      <div className="section-label" id="approvals-heading">
        Approvals <span className="count">{approvals.length}</span>
      </div>
      <ul className="approval-list">
        {approvals.map((a) => (
          <ApprovalRow
            key={a.id}
            id={a.id}
            tool={a.action.tool}
            title={approvalTitle(a)}
            command={approvalCommand(a)}
            actions={
              <form action={decide} className="approval-actions">
                <input type="hidden" name="approvalId" value={a.id} />
                <button type="submit" name="decision" value="reject" data-decision="reject" className="button quiet">
                  Decline
                </button>
                <button type="submit" name="decision" value="approve" data-decision="approve" className="button primary">
                  Approve
                </button>
              </form>
            }
          />
        ))}
      </ul>
    </section>
  );
}
