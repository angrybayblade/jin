import { Machines } from "@/components/Machines";
import { daemon, type Machine, type Status } from "@/lib/daemon";

export const dynamic = "force-dynamic";

export default async function MachinesPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const [machines, status, { m }] = await Promise.all([daemon<Machine[]>("/api/machines", { local: true }), daemon<Status>("/api/status", { local: true }).catch(() => null), searchParams]);
  return <Machines machines={machines} selected={m ?? null} localName={status?.name ?? null} />;
}
