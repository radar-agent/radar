// The work graph, for everything or one scope (#/graph?scope=stream:catalog | epic:rd-… | repo:…).
import { WorkflowIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { type Graph, qs, type StreamSummary, useApi } from "@/lib/api";
import { cn } from "@/lib/utils";

export const WorkGraph = lazy(() => import("@/components/WorkGraph"));

export function GraphPage({ scope }: { scope: string }) {
  const g = useApi<Graph>(`/api/graph${qs({ scope })}`);
  const streams = useApi<StreamSummary[]>("/api/streams");
  const tabs = [
    { scope: "", label: "Everything" },
    ...(streams.data ?? []).map((s) => ({ scope: `stream:${s.name}`, label: s.name === "general" ? "General" : s.name })),
  ];
  const known = tabs.some((t) => t.scope === scope);
  return (
    <>
      <PageHeader
        title="Work graph"
        sub="Every ticket, coloured by where it stands. Arrows point at what gets unblocked; boxes are epics; a ringed card is ready and starts next. Point at a ticket to light its chain, click it for details, double-click to open it."
      />
      <div className="mb-4 flex flex-wrap gap-1">
        {tabs.map((t) => (
          <a
            key={t.scope}
            href={`#/graph${qs({ scope: t.scope })}`}
            className={cn(
              "rounded-lg px-2.5 py-1 text-sm no-underline transition-colors",
              t.scope === scope ? "bg-accent font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {t.label}
          </a>
        ))}
        {!known && scope ? <span className="rounded-lg bg-accent px-2.5 py-1 font-mono text-sm text-primary">{scope}</span> : null}
      </div>
      {g.error ? (
        <Empty icon={<WorkflowIcon />} title="No such scope">
          {g.error.message}
        </Empty>
      ) : g.isLoading || !g.data ? (
        <Skeleton className="h-[70vh]" />
      ) : !g.data.nodes.length ? (
        <Empty icon={<WorkflowIcon />} title="Nothing here yet">
          No tickets in this scope{g.data.hiddenDone ? ` finished in the last week (${g.data.hiddenDone} older)` : ""}.
        </Empty>
      ) : (
        <Suspense fallback={<Skeleton className="h-[70vh]" />}>
          <WorkGraph graph={g.data} height={Math.max(480, window.innerHeight - 260)} />
        </Suspense>
      )}
    </>
  );
}
