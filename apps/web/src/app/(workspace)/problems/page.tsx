import { ProblemsPage } from "@/components/Problems";
import { daemon, homeMachine, thisMachineName, type Machine, type Problem } from "@/lib/daemon";

export const dynamic = "force-dynamic";

/** What failed in the background, on this machine, the home and every connected machine. */
export default async function Page() {
  const [machines, here] = await Promise.all([daemon<Machine[]>("/api/machines", { local: true }).catch(() => [] as Machine[]), thisMachineName()]);
  const home = homeMachine();
  const where = [{ id: "local", label: here }, ...machines.filter((m) => m.connected).map((m) => ({ id: m.id, label: m.id === home ? `${m.label} (home)` : m.label }))];
  const groups = await Promise.all(
    where.map(async (m) => {
      try {
        return { ...m, problems: await daemon<Problem[]>("/api/problems", { machine: m.id, timeoutMs: 4000 }), error: null };
      } catch (err) {
        return { ...m, problems: [] as Problem[], error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  return <ProblemsPage groups={groups} />;
}
