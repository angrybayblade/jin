"use client";
import { PickCard, PickRow, SettingsPage, SidePanel } from "./SettingsPage";
import { Check, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cancelSetupSignIn, checkSetupAuth, getSetup, installSetupTool, installSetupWorkspace, startSetupSignIn, submitSetupSignInCode, adoptSetupWorkspace } from "@/lib/actions";
import type { SetupState } from "@/lib/daemon";
import { SignInList, SignInPanel, type SignInActions } from "./Machines";
import { AddWorkspacePanel, WorkspaceList, WorkspacePanel, type WorkspaceCtl } from "./MachineWorkspaces";

const actions: SignInActions = {
  where: "this machine",
  start: startSetupSignIn,
  cancel: cancelSetupSignIn,
  code: submitSetupSignInCode,
  install: installSetupTool,
};

/** What jin needs signed in before it is ready (the rest can wait). */
const NEEDED = ["gh", "claude"];

type Picked = { kind: "add" } | { kind: "workspace"; id: string } | { kind: "signin"; tool: string } | { kind: "ready" };

/**
 * First-run setup for this machine: a workspace, and gh and Claude Code signed in. The main column
 * gives each in a row; the side panel holds what is picked, and on its own the next step left.
 */
export function Setup({ initial }: { initial: SetupState }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [picked, setPicked] = useState<Picked | null>(null);
  const refresh = () => void getSetup().then(setS, () => {});
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 1500);
    return () => clearInterval(t);
  }, []);
  const ctl: WorkspaceCtl = {
    machine: "local",
    where: "this machine",
    list: s.workspaces,
    candidates: s.candidates,
    providers: s.providers,
    step: s.install ?? null,
    busy: false,
    use: (provider, path) => adoptSetupWorkspace(path, provider).then((r) => (router.refresh(), r)),
    install: (provider, source) => installSetupWorkspace(provider, source),
    refresh,
  };
  const installing = s.install?.state === "running";
  const missing = s.auth.find((a) => NEEDED.includes(a.tool) && a.state !== "signed-in");
  // Nothing picked: the next step left, or that jin is ready.
  const next: Picked = !s.workspaces.length || installing ? { kind: "add" } : missing ? { kind: "signin", tool: missing.tool } : { kind: "ready" };
  const shown = picked ?? next;
  const row = shown.kind === "workspace" ? s.workspaces.find((w) => w.id === shown.id) : undefined;
  const auth = shown.kind === "signin" ? s.auth.find((a) => a.tool === shown.tool) : undefined;
  const side =
    shown.kind === "add" ? (
      <AddWorkspacePanel ctl={ctl} onAdded={() => setPicked(null)} />
    ) : row ? (
      <WorkspacePanel key={row.id} ctl={ctl} row={row} onGone={() => (setPicked(null), refresh(), router.refresh())} />
    ) : auth ? (
      <SignInPanel actions={actions} auth={auth} refresh={refresh} />
    ) : (
      <SidePanel
        title={s.ready ? "jin is ready" : "Set up jin"}
        meta={s.ready ? "a workspace, and GitHub and Claude Code signed in" : "a workspace, then GitHub and Claude Code signed in"}
      >
        <div className="side-about">
          <p className="meta">jin&apos;s coding agents work in a workspace: your repos, and the tooling that gives each task its own checkouts. Signing in opens your browser; any code shows here.</p>
        </div>
      </SidePanel>
    );
  return (
    <SettingsPage
      title="Set up jin"
      meta={<>on this machine</>}
      side={side}
      actions={
        s.ready && (
          <Link href="/" className="button small primary">
            Open jin
          </Link>
        )
      }
    >
      <WorkspaceList
        ctl={ctl}
        picked={shown.kind === "workspace" ? shown.id : null}
        adding={shown.kind === "add"}
        onPick={(id) => setPicked({ kind: "workspace", id })}
        onAdd={() => setPicked({ kind: "add" })}
        onStep={() => setPicked({ kind: "add" })}
      />
      <SignInList auths={s.auth} meta="signing in opens your browser; any code shows here" onCheck={() => void checkSetupAuth().then(refresh)} picked={auth?.tool ?? null} onPick={(tool) => setPicked({ kind: "signin", tool })} />
      <PickCard title="Ready">
        <PickRow
          picked={shown.kind === "ready"}
          onPick={() => setPicked({ kind: "ready" })}
          lead={s.ready ? <Check size={14} className="step-done" /> : installing ? <LoaderCircle size={14} className="spin" /> : <span className="machine-dot is-idle" />}
          name={s.ready ? "jin is ready" : "Not yet"}
          detail={s.ready ? "open it from the header" : !s.workspaces.length ? "pick a workspace to finish" : "sign in to GitHub and Claude Code to finish"}
        />
      </PickCard>
    </SettingsPage>
  );
}
