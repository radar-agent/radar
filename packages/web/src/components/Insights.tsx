// The Insights cards (docs/plans/insights.md, "The Insights page"): one set of components over /api/insights, drawn the
// same for the whole page, a workstream, a ticket and one of Radar's own sessions. Tokens first, then time, then where
// they went. Charts are Recharts through the shadcn Chart container, coloured from the theme's --chart-* palette
// (lib/insights.ts says which slot each thing keeps); the heatmap and the bars are plain HTML. The pieces live in
// ./insights/: parts (toggles, donut, bars, panels), overview (the page's cards), run (one run's).
import { InfoIcon } from "lucide-react";
import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import {
  dayLabel,
  fmtExact,
  fmtMs,
  fmtTokens,
  type Insights,
  pct,
  type Range,
  type SectionRow,
  shortConfig,
  type Totals,
  useInsights,
  type Waste,
} from "@/lib/insights";
import { href, useRoute } from "@/lib/router";
import { cn } from "@/lib/utils";
import {
  Commands,
  type Dim,
  Heatmap,
  Kpis,
  List,
  type Pick,
  Ranking,
  RolesCard,
  SkillLoads,
  TimingStats,
  TokenStats,
  TokensByDay,
  ToolCalls,
} from "./insights/overview";
import { Approx, Chip, Fade, Head, Meter, Open, Quiet, Seg } from "./insights/parts";
import { RunCards, RunPicker } from "./insights/run";

export { type Dim, Heatmap, Kpis, TokensByDay } from "./insights/overview";
export { Chip, Fade, Open, Quiet, Seg } from "./insights/parts";
export { RunCards } from "./insights/run";

// ------------------------------------------------------------------------------------------------- starting context
/** `className` places it in the page's grid; spanning two columns, its rows take two columns too (until xl). */
export function ContextRankings({ data, className }: { data: Insights["rankings"]; className?: string }) {
  const [tab, setTab] = useState<"section" | "rules">("section");
  const rows: SectionRow[] = tab === "section" ? data.section : data.rules.map((r) => ({ ...r }));
  const wide = className?.includes("col-span-2");
  return (
    <Card className={cn("min-w-0", className)}>
      <Head
        title={
          <>
            Starting context <Approx />
          </>
        }
        sub={
          tab === "section"
            ? "What every run pays before it does anything, by section of Radar's prompt."
            : "The rules section, by repo and role: a long rule in a wide scope is paid on every run."
        }
      >
        <Seg
          label="Context by"
          value={tab}
          onChange={setTab}
          size="xs"
          options={[
            { id: "section", label: "Sections" },
            { id: "rules", label: "Rules" },
          ]}
        />
      </Head>
      <CardContent className="pt-3">
        <List
          className={cn("max-h-72 overflow-y-auto pr-1", wide && "md:grid md:grid-cols-2 md:gap-x-6 xl:flex")}
          empty="No starting context recorded in this scope."
          rows={rows.map((r) => ({
            key: r.key,
            label: r.key,
            value: r.tokens,
            text: <>{fmtTokens(r.avgTokens)}/run</>,
            sub: (
              <>
                <span>
                  {fmtTokens(r.tokens)} over {fmtExact(r.runs)} run{r.runs === 1 ? "" : "s"}
                </span>
                {r.avgItems != null ? <span>{r.avgItems} items on average</span> : null}
              </>
            ),
          }))}
        />
        {tab === "rules" ? (
          <p className="mt-3 flex gap-1.5 text-xs text-muted-foreground">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
            The ledger keeps the rules section's size and count per run, not each rule's: ranking single rules needs a row per rule.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- waste (7e)
export function WasteCard({ waste, totals }: { waste: Waste; totals: Totals }) {
  const [hover, setHover] = useState<string | null>(null);
  const max = Math.max(1, ...waste.reasons.map((r) => r.tokens));
  return (
    <Card className="min-w-0">
      <Head
        title="Waste"
        sub="Tokens on runs that bought nothing. Each run counts once, under the first reason that fits. Point at a reason for its runs."
      />
      <CardContent className="pt-3">
        {!waste.runs ? (
          <Quiet>
            No waste found: no run was reaped after handing back, cut short by an infrastructure failure, or a PR round that pushed nothing.
          </Quiet>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-heading text-2xl font-semibold text-heading">{fmtTokens(waste.tokens)}</span>
              <span className="text-sm text-muted-foreground">
                on {waste.runs} run{waste.runs === 1 ? "" : "s"} · {pct(waste.share, 1)} of {fmtTokens(totals.tokens)}
              </span>
            </div>
            <ol className="mt-3 flex flex-col gap-1" onMouseLeave={() => setHover(null)}>
              {waste.reasons.map((r) => (
                <li
                  key={r.reason}
                  className={cn(
                    "rounded-md px-1 py-0.5 transition-opacity",
                    !r.runs && "opacity-50",
                    hover && hover !== r.reason && "opacity-40",
                  )}
                  onMouseEnter={() => setHover(r.reason)}
                >
                  <div className="flex items-baseline gap-2 text-sm">
                    <span className="min-w-0 flex-1 leading-snug text-heading">{r.label}</span>
                    <span className="font-mono text-xs text-heading tabular-nums">{fmtTokens(r.tokens)}</span>
                    <span className="w-14 text-right font-mono text-[0.7rem] text-muted-foreground tabular-nums">
                      {r.runs} run{r.runs === 1 ? "" : "s"}
                    </span>
                  </div>
                  <Meter className="mt-1" value={r.tokens} max={max} />
                </li>
              ))}
            </ol>
            <div className="mt-4 plot-label text-muted-foreground">Costliest</div>
            <ol className="mt-1.5 flex max-h-64 flex-col overflow-y-auto">
              {waste.top
                .filter((r) => !hover || r.reason === hover)
                .slice(0, 10)
                .map((r) => (
                  <li key={`${r.ticket}#${r.epoch}`} className="border-t py-1.5 first:border-t-0">
                    <a
                      href={`${href("ticket", r.ticket)}?run=${r.epoch}`}
                      className="group flex items-baseline gap-2 rounded-sm text-foreground no-underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      <span className="font-mono text-xs text-primary group-hover:underline">
                        {r.ticket}#{r.epoch}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={r.config ?? undefined}>
                        {r.role} · {shortConfig(r.config)}
                      </span>
                      <span className="font-mono text-xs text-heading tabular-nums">{fmtTokens(r.tokens)}</span>
                    </a>
                    <div className="truncate text-[0.7rem] text-muted-foreground" title={r.why}>
                      {r.why}
                    </div>
                  </li>
                ))}
            </ol>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function Gaps({ gaps }: { gaps: string[] }) {
  if (!gaps.length) return null;
  return (
    <details className="group mt-4 rounded-lg border border-dashed px-4 py-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none py-1 outline-none focus-visible:text-foreground">
        What the ledger doesn't record yet ({gaps.length})
      </summary>
      <ul className="mt-1 mb-1 list-disc pl-4">
        {gaps.map((g) => (
          <li key={g}>{g}</li>
        ))}
      </ul>
    </details>
  );
}

/** The cards for a scope, in the plan's order: tokens first, then time, then where it went. A workstream's page and
 *  the Insights page both draw these. */
export function InsightsBody({
  d,
  busy,
  active,
  onPick,
  onDay,
  day,
  fixed = [],
}: {
  d: Insights;
  busy: boolean;
  active: Partial<Record<Dim, string>>;
  onPick?: Pick;
  onDay?: (d: string) => void;
  day?: string;
  fixed?: Dim[];
}) {
  const where = (["stream", "repo", "machine"] as Dim[]).filter((x) => !fixed.includes(x));
  return (
    <Fade busy={busy} className="flex flex-col gap-4">
      {d.coverage != null ? (
        <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
          The ledger covers every run and Radar&apos;s own sessions from {new Date(d.coverage).toLocaleString()}: this range starts there,
          so nothing earlier is set against part of what happened.
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <Kpis t={d.totals} unattributed={d.unattributed} onPick={onPick} />
        <Heatmap cells={d.heatmap} day={day} onDay={onDay} />
      </div>
      <TokensByDay rows={d.byDay} onDay={onDay} day={day} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TokenStats d={d} onPick={onPick} />
        <TimingStats d={d} onPick={onPick} />
      </div>
      <RolesCard roles={d.roles} split={d.categories.split} active={active.role} onPick={onPick} scope={d.scope} since={d.range} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Ranking title={where.length > 1 ? "By stream / repo" : "By repo"} dims={where} d={d} active={active} onPick={onPick} />
        <SkillLoads d={d} />
        <ToolCalls d={d} />
        <Commands d={d} />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Ranking title="Who and on what" dims={["role", "config"]} d={d} active={active} onPick={onPick} />
        <WasteCard waste={d.waste} totals={d.totals} />
        <ContextRankings data={d.rankings} className="md:col-span-2 xl:col-span-1" />
      </div>
      <Gaps gaps={d.gaps} />
    </Fade>
  );
}

export function InsightsSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-[5fr_4fr]">
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: six fixed loading placeholders; their position is all they are
            <Skeleton key={i} className="h-[74px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-[160px] rounded-xl" />
      </div>
      <Skeleton className="h-72 rounded-xl" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- a ticket's runs
/** A ticket's runs (its page): pick one, see its context, timeline and timing. The latest is shown first, or the one
 *  the address names (`#/ticket/<id>?run=<epoch>`, where a run in any Insights list links). */
export function TicketRuns({ id, running }: { id: string; running: boolean }) {
  const route = useRoute();
  const all = useInsights(`ticket:${id}`, "all");
  const asked = route.params.get("run");
  const [pick, setPick] = useState<string | null>(asked ? `${id}#${asked}` : null);
  const runs = all.data?.runs ?? [];
  const chosen = pick && runs.some((r) => `${r.ticket}#${r.epoch}` === pick) ? pick : runs[0] ? `${runs[0].ticket}#${runs[0].epoch}` : null;
  const one = useInsights(chosen ? `run:${chosen}` : null, "all");
  const t = all.data?.totals;
  return (
    <section
      className="mt-6 flex flex-col gap-4"
      aria-label="Runs"
      ref={(el) => {
        if (el && asked && !pick) el.scrollIntoView({ block: "start" });
      }}
    >
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-lg">Runs</h2>
        {t?.requests ? (
          <span className="font-mono text-xs text-muted-foreground">
            <span className="text-heading">{fmtTokens(t.tokens)}</span> tokens over {t.runs} run{t.runs === 1 ? "" : "s"} ·{" "}
            {fmtMs(t.activeMs)} active · {pct(t.cacheHit)} cached
          </span>
        ) : null}
        <span className="ml-auto">
          <Open to={`#/insights?since=all&scope=${encodeURIComponent(`ticket:${id}`)}`}>In Insights</Open>
        </span>
      </div>
      {all.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : !runs.length ? (
        <Quiet>
          {running
            ? "This ticket's worker is running now. Its requests are added to the ledger when the run ends, then its context and timing show here."
            : "No runs recorded in the usage ledger for this ticket (it has none yet, or they ran before the ledger)."}
        </Quiet>
      ) : (
        <>
          {runs.length > 1 ? <RunPicker runs={runs} value={chosen ?? ""} onChange={setPick} /> : null}
          {running ? (
            <p className="text-xs text-muted-foreground">A run is going now; it shows here once it ends and its requests are folded in.</p>
          ) : null}
          {one.data?.run ? <RunCards d={one.data} busy={one.isPlaceholderData} /> : <Skeleton className="h-96 rounded-xl" />}
        </>
      )}
    </section>
  );
}

/** A workstream's usage (its page): the Insights cards scoped to the stream, with their own range. */
export function StreamInsights({ name }: { name: string }) {
  const [since, setSince] = useState<Range>("30d");
  const [day, setDay] = useState<string | undefined>();
  const scope = `stream:${name}${day ? `,day:${day}` : ""}`;
  const q = useInsights(scope, since);
  return (
    <section className="mt-4 flex flex-col gap-4" aria-label="Usage">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg">Usage</h2>
        {day ? <Chip onRemove={() => setDay(undefined)}>{dayLabel(day, { weekday: "short", month: "short", day: "numeric" })}</Chip> : null}
        <Seg
          label="Time range"
          value={day ? ("" as Range) : since}
          onChange={(r) => {
            setDay(undefined);
            setSince(r);
          }}
          options={[
            { id: "today", label: "Today" },
            { id: "7d", label: "7 days" },
            { id: "30d", label: "30 days" },
          ]}
        />
        <Open to={`#/insights?since=${since}&scope=${encodeURIComponent(scope)}`}>In Insights</Open>
      </div>
      {q.error ? (
        <Quiet>{q.error.message}</Quiet>
      ) : !q.data ? (
        <InsightsSkeleton />
      ) : !q.data.totals.requests && !q.data.heatmap.some((h) => h.tokens) ? (
        <Quiet>No usage recorded for this stream yet. A run's tokens are counted when it ends.</Quiet>
      ) : (
        <InsightsBody
          d={q.data}
          busy={q.isPlaceholderData}
          active={{ stream: name }}
          fixed={["stream"]}
          day={day}
          onDay={(d) => setDay(day === d ? undefined : d)}
        />
      )}
    </section>
  );
}
