// The Insights cards load on first use (Recharts is most of their weight), so the rest of the UI stays light.
import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/misc";

const Runs = lazy(() => import("./Insights").then((m) => ({ default: m.TicketRuns })));
const Stream = lazy(() => import("./Insights").then((m) => ({ default: m.StreamInsights })));
export const InsightsPage = lazy(() => import("../pages/Insights").then((m) => ({ default: m.Insights })));

export const TicketRuns = (p: { id: string; running: boolean }) => (
  <Suspense fallback={<Skeleton className="mt-6 h-64 rounded-xl" />}>
    <Runs {...p} />
  </Suspense>
);
export const StreamInsights = (p: { name: string }) => (
  <Suspense fallback={<Skeleton className="mt-4 h-96 rounded-xl" />}>
    <Stream {...p} />
  </Suspense>
);
