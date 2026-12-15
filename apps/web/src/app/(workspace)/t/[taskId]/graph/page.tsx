import { TaskGraph } from "@/components/graph/TaskGraph";
import { currentMachine } from "@/lib/daemon";
import { taskHref } from "@/lib/paths";

export const dynamic = "force-dynamic";

/** A task's journal as a graph: every checkpoint, what rests on what, and an inspector. */
export default async function TaskGraphPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return <TaskGraph taskId={taskId} back={taskHref(await currentMachine(), taskId)} />;
}
