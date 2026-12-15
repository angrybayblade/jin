import { notFound } from "next/navigation";
import { DemoGraph } from "@/components/graph/DemoGraph";

/** The graph inspector on demo data, in development only (/dev/graph). */
export default function DevGraphPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DemoGraph />;
}
