import { AlertTriangleIcon, ClockIcon, LinkIcon, PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { type Board, type Card, qs, type StreamSummary, useApi } from "@/lib/api";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

const COLS: { key: keyof Board; title: string; note: string; cap: number; tone?: string }[] = [
  { key: "running", title: "Running", note: "Agents working now", cap: 60, tone: "bg-primary" },
  { key: "review", title: "Review", note: "Handed back to you", cap: 60, tone: "bg-info" },
  { key: "ready", title: "Ready", note: "Starts when there's room", cap: 60, tone: "bg-primary/50" },
  { key: "waiting", title: "Waiting", note: "Blocked, or retrying", cap: 60, tone: "bg-warning" },
  { key: "backlog", title: "Backlog", note: "Not queued until you say", cap: 40 },
  { key: "done", title: "Done", note: "Recently finished", cap: 15 },
];

function TicketCard({ t }: { t: Card }) {
  return (
    <a
      href={href("ticket", t.id)}
      className={cn(
        "block rounded-md border border-l-2 bg-card p-3 text-foreground no-underline shadow-xs transition-colors hover:border-ring/60",
        t.priority <= 1 ? "border-l-primary" : "border-l-border",
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[0.68rem] text-muted-foreground">{t.id}</span>
        <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">P{t.priority}</span>
      </div>
      <div className="mt-1 line-clamp-3 text-sm leading-snug text-heading">{t.title}</div>
      {t.repo || (t.role && t.role !== "coder") || t.blockedBy.length || t.deferred || t.attempts ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {t.repo ? <Badge>{t.repo}</Badge> : null}
          {t.role && t.role !== "coder" ? <Badge>{t.role}</Badge> : null}
          {t.blockedBy.length ? (
            <Badge variant="warning">
              <LinkIcon /> {t.blockedBy.length === 1 ? t.blockedBy[0] : `${t.blockedBy.length} blockers`}
            </Badge>
          ) : null}
          {t.deferred ? (
            <Badge variant="warning">
              <ClockIcon /> retry {new Date(t.deferred).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </Badge>
          ) : null}
          {t.attempts ? (
            <Badge variant="destructive">
              <AlertTriangleIcon /> {t.attempts} failed
            </Badge>
          ) : null}
        </div>
      ) : null}
    </a>
  );
}

export function BoardPage({ stream }: { stream: string }) {
  const b = useApi<Board>(`/api/board${qs({ stream })}`);
  const streams = useApi<StreamSummary[]>("/api/streams");
  const named = (streams.data ?? []).filter((s) => s.name !== "general");
  return (
    <>
      <PageHeader title="Board" sub="Columns are worked out from each ticket's state; you never drag between them.">
        <Button asChild>
          <a href="#/new/ticket">
            <PlusIcon /> New ticket
          </a>
        </Button>
      </PageHeader>
      {named.length ? (
        <nav className="mb-4 flex flex-wrap gap-1" aria-label="Workstream">
          {[{ name: "", label: "All" }, ...named.map((s) => ({ name: s.name, label: s.name })), { name: "general", label: "General" }].map(
            (s) => (
              <a
                key={s.name}
                href={`#/board${qs({ stream: s.name })}`}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-sm no-underline transition-colors",
                  s.name === stream ? "bg-accent font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {s.label}
              </a>
            ),
          )}
        </nav>
      ) : null}
      {b.isLoading || !b.data ? (
        <Skeleton className="h-[70vh]" />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {COLS.map((c) => {
            const list = b.data[c.key];
            return (
              <section
                key={c.key}
                className={cn("flex flex-col rounded-lg bg-muted/40 p-2", list.length ? "min-w-[240px] flex-1" : "w-36 shrink-0")}
              >
                <header className="flex items-center gap-2 px-1.5 pt-1 pb-2">
                  <span className={cn("size-2 rounded-full bg-border", c.tone)} />
                  <h2 className="text-sm">{c.title}</h2>
                  <span className="font-mono text-xs text-muted-foreground">{list.length}</span>
                </header>
                <p className="px-1.5 pb-2 text-xs text-muted-foreground">{c.note}</p>
                <div className="flex max-h-[72vh] flex-col gap-2 overflow-y-auto">
                  {list.slice(0, c.cap).map((t) => (
                    <TicketCard key={t.id} t={t} />
                  ))}
                  {!list.length ? <div className="px-1.5 py-4 text-center text-xs text-muted-foreground">–</div> : null}
                  {list.length > c.cap ? (
                    <a className="px-1.5 py-2 text-xs" href={`#/r/ticket?status=${c.key === "done" ? "done" : c.key}`}>
                      +{list.length - c.cap} more
                    </a>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
