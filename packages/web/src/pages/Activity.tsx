import { ArrowRightIcon, ChartColumnIcon } from "lucide-react";
import { useState } from "react";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { type LogEntry, type LoopMetrics, useApi } from "@/lib/api";
import { cn } from "@/lib/utils";

export function Activity() {
  const loop = useApi<LoopMetrics[]>("/api/loop?days=30");
  const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
  const logs = useApi<LogEntry[]>("/api/logs?lines=300");
  const [filter, setFilter] = useState("");
  const shown = (logs.data ?? [])
    .slice()
    .reverse()
    .filter((e) => !filter || `${e.proc} ${e.event} ${e.msg} ${e.task ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <PageHeader title="Activity" sub="How the work is going, and the log every Radar process writes." />
      <a
        href="#/insights"
        className="group mb-5 flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-foreground no-underline transition-colors hover:border-ring/60"
      >
        <ChartColumnIcon className="size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-heading">Tokens, time and usage moved to Insights</div>
          <div className="text-xs text-muted-foreground">
            Where the agents' tokens and time go, by workstream, repo, role, configuration and machine, and each run's context.
          </div>
        </div>
        <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </a>
      <Card className="mb-5">
        <CardContent>
          <CardTitle className="mb-1">How the work is going (30 days)</CardTitle>
          <p className="mb-3 text-sm text-muted-foreground">
            The development loop's numbers. The first weeks are the baseline its thresholds get tuned from.
          </p>
          {loop.isLoading ? (
            <Skeleton className="h-24" />
          ) : loop.data?.length ? (
            <Table>
              <THead>
                <TR>
                  {[
                    "Role",
                    "Tickets",
                    "$/ticket",
                    "Reviews",
                    "Blocked",
                    "Repeat findings",
                    "Fixed",
                    "Verifier rejected",
                    "Step-backs",
                    "Proposals",
                    "Restarts",
                  ].map((h) => (
                    <TH key={h}>{h}</TH>
                  ))}
                </TR>
              </THead>
              <TBody>
                {loop.data.map((m) => (
                  <TR key={m.role}>
                    <TD>{m.role}</TD>
                    <TD>{m.tickets}</TD>
                    <TD>${m.costPerTicket.toFixed(2)}</TD>
                    <TD>{m.reviews}</TD>
                    <TD>{m.blockedRounds}</TD>
                    <TD>{pct(m.repeatRate)}</TD>
                    <TD>{pct(m.resolutionRate)}</TD>
                    <TD>{pct(m.verifierRejectRate)}</TD>
                    <TD>{m.stepBacks}</TD>
                    <TD>
                      {m.proposals}
                      {m.proposalsRejected ? ` (${m.proposalsRejected} rejected)` : ""}
                    </TD>
                    <TD>{m.restarts}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing measured yet.</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent>
          <div className="mb-2 flex items-center gap-3">
            <CardTitle>Log</CardTitle>
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter…" className="ml-auto h-8 max-w-60" />
          </div>
          <div className="max-h-[60vh] overflow-auto rounded-md bg-code p-3 font-mono text-[0.72rem] leading-relaxed">
            {shown.map((e, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: log lines have no id, and two can share a timestamp and text
                key={`${e.ts}${i}`}
                className={cn("whitespace-pre-wrap", e.level === "warn" && "text-warning", e.level === "error" && "text-destructive")}
              >
                <span className="text-muted-foreground">{e.ts.slice(11, 19)}</span> {e.proc.padEnd(10)}{" "}
                <span className="text-muted-foreground">{e.event.padEnd(22)}</span> {e.msg}
                {e.task ? <span className="text-muted-foreground"> task={e.task}</span> : null}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
