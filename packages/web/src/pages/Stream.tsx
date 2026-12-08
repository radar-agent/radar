// Workstreams: the list (#/streams) and one stream's page (#/streams/<name>): its driving facts and counts, its team
// (Radar as captain, the members by role, the dependency graph), its agent network, the lanes of who did what with
// whom, and where its tokens went. Any running ticket, wherever it shows, opens its worker panel (live stream and a
// message box); a lane's event opens beside it too.
import { ArrowRightIcon, FlagIcon, GaugeIcon, TargetIcon, TriangleAlertIcon, WorkflowIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { SidePanel } from "@/components/fleet/bits";
import { AgentEvents, EventPanelBody } from "@/components/fleet/Items";
import { Lanes } from "@/components/fleet/Lanes";
import { Network, NetworkControls } from "@/components/fleet/Network";
import { TeamView } from "@/components/fleet/Team";
import { HoldBadge, HoldBanner, heldBy } from "@/components/HoldBanner";
import { StreamInsights } from "@/components/InsightsLazy";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { WorkerSidePanel } from "@/components/WorkerPanel";
import { type StreamPage as Page, qs, type StreamSummary, type Tone, useApi } from "@/lib/api";
import { EV_LABEL, type Fleet, type LaneEvent } from "@/lib/fleet";
import { since, toneVar } from "@/lib/graph";
import { href } from "@/lib/router";
import { cn, when } from "@/lib/utils";

export function Streams() {
  const s = useApi<StreamSummary[]>("/api/streams");
  return (
    <>
      <PageHeader
        title="Workstreams"
        sub="Named groups of tickets with workers and checkouts set aside for them. General is everything no stream matches. The lead manages them with radar stream; so can you."
      />
      {s.isLoading || !s.data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {s.data.map((x) => (
            <a
              key={x.name}
              href={href("streams", x.name)}
              className="group rounded-xl border bg-card p-4 text-foreground no-underline transition-colors hover:border-ring/60"
            >
              <div className="flex items-center gap-2">
                <span className="font-heading text-heading">{x.name === "general" ? "General" : x.name}</span>
                {x.held ? <HoldBadge held={x.held} /> : null}
                {x.running ? <span className="size-2 animate-pulse rounded-full" style={{ background: toneVar("working") }} /> : null}
                <ArrowRightIcon className="ml-auto size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </div>
              {x.title ? <div className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">{x.title}</div> : null}
              {x.held ? (
                <div className="mt-2 rounded-md border border-warning/60 bg-warning/10 px-2 py-1.5 text-xs">
                  <div className="line-clamp-2 font-medium text-heading">{x.held.why || "held"}</div>
                  <div className="mt-0.5 text-muted-foreground">
                    by {heldBy(x.held.by)} · {x.held.until ? `until ${when(x.held.until)}` : "until resumed"} ·{" "}
                    {x.held.all ? "everything" : "new work only"}
                  </div>
                </div>
              ) : null}
              <div className="mt-3 flex gap-4 font-mono text-xs text-muted-foreground">
                <span>
                  <span className="text-heading">{x.running}</span> running
                </span>
                <span>
                  <span className="text-heading">{x.ready}</span> ready
                </span>
                <span>
                  <span className="text-heading">{x.open}</span> open
                </span>
                {x.name !== "general" ? (
                  <span className="ml-auto">
                    reserve {x.reserve}
                    {x.cap !== null ? ` · cap ${x.cap}` : ""}
                  </span>
                ) : null}
              </div>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-[6.5rem] rounded-lg border bg-card px-3 py-2">
      <div className="plot-label flex items-center gap-1.5 text-muted-foreground">
        {tone ? <span className="size-1.5 rounded-full" style={{ background: toneVar(tone) }} /> : null}
        {label}
      </div>
      <div className="mt-0.5 font-heading text-xl text-heading tabular-nums">{value}</div>
    </div>
  );
}

const LEVEL_SAYS = [
  "only you queue its work; what the lead files is a proposal",
  "what the lead queues waits for your yes",
  "the lead queues its planned work",
  "the lead queues its planned work, and when it runs dry a plan pass queues the next batch",
  "drives milestone to milestone toward its goal",
];

/** The header's driving facts: a hold, the goal and milestone, the autonomy level, and the latest news about it. */
function DriveHeader({ d, name, now }: { d: Page["drive"]; name: string; now: number }) {
  return (
    <div className="mb-4 flex flex-col gap-2 text-sm">
      {d.held ? <HoldBanner name={name} held={d.held} /> : null}
      {d.goal || d.milestone ? (
        <div className="flex flex-col gap-1">
          {d.goal ? (
            <div className="flex items-start gap-2">
              <TargetIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span>
                <span className="text-muted-foreground">Goal:</span> <span className="text-heading">{d.goal}</span>
              </span>
            </div>
          ) : null}
          {d.milestone ? (
            <div className="flex items-start gap-2">
              <FlagIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span>
                <span className="text-muted-foreground">Milestone:</span> <span className="text-heading">{d.milestone}</span>
                {d.done_when ? <span className="text-muted-foreground"> · done when {d.done_when}</span> : null}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex items-start gap-2 text-muted-foreground">
        <GaugeIcon className="mt-0.5 size-4 shrink-0" />
        <span>
          Autonomy{" "}
          <span className="font-mono text-heading">
            {d.autonomy.level} ({d.autonomy.name})
          </span>
          : {LEVEL_SAYS[d.autonomy.level] ?? ""}. Ceiling {d.autonomy.ceiling}
          {d.autonomy.pinned ? ", pinned by you" : ""}.
        </span>
      </div>
      {d.news ? (
        <div className={cn("flex items-start gap-2", d.starved ? "text-heading" : "text-muted-foreground")}>
          <TriangleAlertIcon className={cn("mt-0.5 size-4 shrink-0", d.starved ? "text-warning" : "")} />
          <span className="min-w-0 break-words">
            {d.news.text}{" "}
            <span className="text-muted-foreground">
              ({since(d.news.at, now)} ago{d.news.to === "lead" ? ", told the lead" : d.news.to === "inbox" ? ", in your inbox" : ""})
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function StreamPage({ name }: { name: string }) {
  const p = useApi<Page>(`/api/streams/${encodeURIComponent(name)}`);
  const [range, setRange] = useState("24h");
  const fq = useApi<Fleet>(`/api/fleet${qs({ stream: name, range })}`);
  // What's lit across the views: a ticket (from a chip, a segment, a graph card) or an agent's lane (a network card).
  const [lit, setLit] = useState<string | null>(null);
  const [hoverLane, setHoverLane] = useState<string | null>(null);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const [worker, setWorker] = useState<string | null>(null);
  const [ev, setEv] = useState<LaneEvent | null>(null);
  const openWorker = useCallback((id: string) => {
    setEv(null);
    setWorker(id);
  }, []);
  const openEvent = useCallback((e: LaneEvent) => {
    setWorker(null);
    setEv(e);
  }, []);
  const closeEvent = useCallback(() => setEv(null), []);
  if (p.error)
    return (
      <Empty icon={<WorkflowIcon />} title={`No stream ${name}`}>
        {p.error.message}
      </Empty>
    );
  if (p.isLoading || !p.data) return <Skeleton className="h-[80vh]" />;
  const d = p.data;
  const s = d.stream;
  const c = d.counts;
  const tickets = d.graph.nodes.filter((n) => n.type !== "epic");
  const finished = tickets.length > 0 && c.open === 0;
  const now = Date.now();
  const f = fq.data;
  const laneOfTicket = (id: string | null) => (id && f?.agents.some((a) => a.ticket === id) ? `worker-${id}` : null);
  const ticketOfLane = (lane: string | null) => (lane?.startsWith("worker-") ? lane.slice(7) : null);
  const litTickets = lit ? new Set([lit]) : null;
  return (
    <>
      <PageHeader
        eyebrow={<a href="#/streams">Workstreams</a>}
        title={s ? s.name : "General"}
        sub={s ? s.title || undefined : "Everything no stream matches."}
      >
        <a href={`#/graph?scope=stream:${encodeURIComponent(name)}`} className="text-sm">
          Full-screen graph →
        </a>
      </PageHeader>
      <DriveHeader d={d.drive} name={s ? s.name : "general"} now={now} />

      <div className="mb-4 flex flex-wrap gap-2">
        <Stat label="Tickets" value={c.tickets} />
        <Stat label="Running" value={c.running} tone="working" />
        <Stat label="Waiting on you" value={c.waiting} tone="waiting" />
        <Stat
          label="Done"
          value={
            <>
              {c.done}
              <span className="text-sm text-muted-foreground">/{tickets.length}</span>
            </>
          }
          tone="done"
        />
        {c.failed ? <Stat label="Failed" value={c.failed} tone="failed" /> : null}
        <Stat label="Messages" value={c.messages} />
      </div>
      {s ? (
        <p className="mb-4 text-sm text-muted-foreground">
          Reserves <span className="text-heading">{s.reserve}</span> worker{s.reserve === 1 ? "" : "s"}
          {s.cap !== null ? `, at most ${s.cap}` : ""}
          {s.lend ? "; lends them when it has nothing ready" : ""}.{" "}
          {d.held.length ? (
            <>Checkouts: {d.held.map((h) => `${h.repo} ${h.leased}/${h.reserved} in use`).join(", ")}.</>
          ) : (
            "No checkouts reserved."
          )}
          {s.land ? ` Lands by ${s.land === "pr" ? "pull request" : "landing locally"}.` : ""}
        </p>
      ) : null}
      {d.warnings.map((w) => (
        <div key={w} className="mb-2 flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/5 px-3 py-2 text-sm">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          {w}
        </div>
      ))}

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>Team</CardTitle>
          <p className="text-xs text-muted-foreground">
            Radar leads it; its workers by role, with what each was handed. Point at a ticket to light its chain; click a running one for
            its worker, live.
          </p>
        </CardHeader>
        <CardContent>
          {finished ? (
            <p className="mb-3 text-sm text-heading">
              Finished: {tickets.filter((n) => n.tone === "done").length} done · {tickets.filter((n) => n.tone === "cancelled").length}{" "}
              cancelled · {tickets.filter((n) => n.attempts > 0).length} had failures
            </p>
          ) : null}
          <TeamView
            d={d}
            f={f}
            lit={lit}
            onLit={(id) => {
              setLit(id);
              setHoverLane(laneOfTicket(id));
            }}
            onOpenWorker={openWorker}
          />
        </CardContent>
      </Card>

      <Card className="mb-4">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Agents</CardTitle>
            <div className="ml-auto">
              <NetworkControls onlyRunning={onlyRunning} setOnlyRunning={setOnlyRunning} range={range} setRange={setRange} />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {f ? (
            <Network
              f={f}
              hover={hoverLane}
              onHover={(id) => {
                setHoverLane(id);
                setLit(ticketOfLane(id));
              }}
              onOpen={openWorker}
              litTickets={litTickets}
              onlyRunning={onlyRunning}
              grouped={false}
              captain={false}
            />
          ) : fq.isError ? (
            <p className="text-sm text-destructive">{(fq.error as Error).message}</p>
          ) : (
            <Skeleton className="h-40" />
          )}
        </CardContent>
      </Card>

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>Who did what with whom</CardTitle>
          <p className="text-xs text-muted-foreground">
            One lane each, on one clock, over the last {range}. Arrows run from Radar to the worker that claimed what it filed or queued.
            Point at a lane to light it; click a marker for the event, a worker's name for its panel.
          </p>
        </CardHeader>
        <CardContent>
          {f ? (
            <Lanes
              f={f}
              hoverLane={hoverLane}
              onHoverLane={(id) => {
                setHoverLane(id);
                setLit(ticketOfLane(id));
              }}
              onOpenEvent={openEvent}
              onOpenWorker={openWorker}
              selectedSeq={ev?.seq ?? null}
            />
          ) : (
            <Skeleton className="h-48" />
          )}
        </CardContent>
      </Card>

      <WorkerSidePanel ticket={worker} onClose={() => setWorker(null)}>
        {f && worker ? <AgentEvents f={f} ticket={worker} /> : null}
      </WorkerSidePanel>
      <SidePanel open={Boolean(ev)} onClose={closeEvent} title={ev ? EV_LABEL[ev.kind] : ""} sub={ev?.ticket ?? undefined}>
        {ev && f ? <EventPanelBody e={ev} f={f} onOpenEvent={openEvent} onOpenWorker={openWorker} /> : null}
      </SidePanel>

      {/* Where the stream's tokens and time went: the Insights cards, scoped to it (components/Insights.tsx). */}
      <StreamInsights name={name} />
    </>
  );
}
