// The Insights page's cards (docs/plans/insights.md, "The Insights page"), tokens first, then time, then where they
// went: the KPI tiles, tokens by day, the activity heatmap, Token Stats and Timing Stats (a donut and its legend each),
// what each role starts with, and the rankings. Every card answers a point with its exact value, and a click with more:
// a category opens what it was made of, a ranking row narrows the page and opens its costliest runs, a role opens its
// sections. Enter opens what a click opens, Escape closes it.
import { InfoIcon } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { ChartContainer, TipCard } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/misc";
import { Tip } from "@/components/ui/tooltip";
import {
  CAT_COLOR,
  CAT_HINT,
  CAT_KEYS,
  type CatKey,
  type Cats,
  CLASS_COLOR,
  CLASS_KEYS,
  CLASS_LABEL,
  catLabel,
  chart,
  type DayRow,
  dayLabel,
  fmtExact,
  fmtMs,
  fmtTokens,
  type Insights,
  isUnattributed,
  parseScope,
  pct,
  type RankRow,
  type RoleRow,
  runHref,
  runLabel,
  type SkillRow,
  scopeString,
  share,
  shortConfig,
  TIME_COLOR,
  TIME2_COLOR,
  type TimeKey,
  type ToolRow,
  type TopRun,
  type Totals,
  UNATTRIBUTED,
  type UnattributedShare,
  useTopRuns,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Approx, Chevron, escCloses, Head, Meter, Panel, Quiet, Reveal, Seg, SegBar, StatDonut, type StatSlice } from "./parts";

export type Dim = "stream" | "repo" | "role" | "config" | "machine";
export type Pick = (dim: Dim, key: string) => void;
const DIM_LABEL: Record<Dim, string> = { stream: "Workstream", repo: "Repo", role: "Role", config: "Configuration", machine: "Machine" };
/** How a group's key reads: a field Radar couldn't pin is Unattributed (a repo's is "no repo"). */
export const keyLabel = (dim: Dim, k: string) =>
  isUnattributed(k)
    ? dim === "repo"
      ? "no repo"
      : "Unattributed"
    : dim === "config"
      ? shortConfig(k)
      : dim === "stream" && k === "general"
        ? "General"
        : k;
const sumCats = (c: Cats | null | undefined) => (c ? CAT_KEYS.reduce((a, k) => a + (c[k] ?? 0), 0) : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${fmtExact(n)} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------------------------------------- KPI tiles
function Tile({
  label,
  value,
  sub,
  children,
  hint,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border bg-card px-3.5 py-2.5 transition-colors hover:border-ring/40" title={hint}>
      <div className="plot-label truncate text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate font-heading text-xl leading-tight font-semibold text-heading">{value}</div>
      {sub ? <div className="mt-0.5 text-[0.7rem] leading-snug text-pretty text-muted-foreground">{sub}</div> : null}
      {children}
    </div>
  );
}

function ClassBar({ t }: { t: Totals }) {
  const [hover, setHover] = useState<string | null>(null);
  return (
    <SegBar
      className="mt-1.5"
      hover={hover}
      onHover={setHover}
      parts={CLASS_KEYS.map((k) => ({ key: k, value: t[k], color: CLASS_COLOR[k], label: CLASS_LABEL[k] }))}
    />
  );
}

const money = (usd: number) => (usd >= 100 ? `$${Math.round(usd).toLocaleString()}` : `$${usd.toFixed(2)}`);

/** The share of tokens Radar couldn't pin, with each field's part; a field a scope can filter by narrows the page to
 *  those rows. */
function UnattributedTile({ u, onPick }: { u: UnattributedShare; onPick?: Pick }) {
  const shown = u.fields.filter((f) => f.tokens > 0);
  return (
    <Tile
      label="Unattributed"
      value={u.share == null ? "–" : `${pct(u.share, 1)} of tokens`}
      hint="Tokens on rows Radar couldn't pin: no role, configuration or model recorded. Stored empty, never guessed"
      sub={
        shown.length ? (
          <span className="flex flex-wrap gap-x-2">
            {shown.map((f) => {
              const dim = (["role", "config", "stream"] as string[]).includes(f.field) ? (f.field as Dim) : null;
              const text = `${f.label} ${fmtTokens(f.tokens)}`;
              return dim && onPick ? (
                <button
                  key={f.field}
                  type="button"
                  className="text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
                  title={`Only the rows with ${f.label}`}
                  onClick={() => onPick(dim, UNATTRIBUTED)}
                >
                  {text}
                </button>
              ) : (
                <span key={f.field}>{text}</span>
              );
            })}
          </span>
        ) : (
          "every token has its role and configuration"
        )
      }
    />
  );
}

/** Tiles, in rows of three where there's room: runs, tokens (fresh first, cache reads apart), cost, cache, tools, time,
 *  and what Radar couldn't pin. */
export function Kpis({ t, unattributed, onPick }: { t: Totals; unattributed?: UnattributedShare; onPick?: Pick }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3">
      <Tile
        label="Runs"
        value={fmtExact(t.runs)}
        sub={`${plural(t.sessions, "session")} · ${t.finished}/${plural(t.tickets, "ticket")} done`}
        hint="A run is a worker's claim of a ticket; a session is one agent conversation (Radar's own sessions and the gate's reviewers included)"
      />
      <Tile
        label="Fresh tokens"
        value={fmtTokens(t.fresh)}
        hint={`${fmtExact(t.fresh)} fresh tokens (fresh input + cache write + output), and ${fmtExact(t.cacheRead)} cache reads apart: ${fmtExact(t.tokens)} in all`}
        sub={`+ ${fmtTokens(t.cacheRead)} cache reads · ${plural(t.requests, "request")}${t.tokensPerFinished != null ? ` · ${fmtTokens(t.tokensPerFinished)}/ticket done` : ""}`}
      >
        <ClassBar t={t} />
      </Tile>
      <Tile
        label="Est. cost"
        value={t.pricedRuns ? money(t.costUsd) : "–"}
        hint="What the harness reported each run cost (the catalog's prices); runs that reported none aren't counted"
        sub={t.usageRuns ? `${t.pricedRuns} of ${plural(t.usageRuns, "run")} priced` : "no run reported a cost"}
      />
      <Tile
        label="Cache hit"
        value={pct(t.cacheHit, 1)}
        sub={`${fmtTokens(t.cacheRead)} of ${fmtTokens(t.cacheRead + t.cacheWrite + t.input)} input read from cache`}
        hint="Of everything the model read, the share that came from the prompt cache"
      />
      <Tile
        label="Tool calls"
        value={fmtExact(t.tools)}
        sub={`tool runs ${fmtMs(t.toolMs)}${t.toolsFailed ? ` · ${t.toolsFailed} failed` : ""}`}
      />
      <Tile
        label="Active time"
        value={fmtMs(t.activeMs)}
        sub={`${plural(t.requests, "model call")} · model ${fmtMs(t.modelMs)}${t.msPerFinished != null ? ` · ${fmtMs(t.msPerFinished)}/ticket done` : ""}`}
        hint="Each agent session's wall time, first request to the end of the last, added up"
      />
      {unattributed ? <UnattributedTile u={unattributed} onPick={onPick} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- tokens by day
export function TokensByDay({ rows, onDay, day }: { rows: DayRow[]; onDay?: (d: string) => void; day?: string }) {
  // Fresh tokens by default: cache reads, most of a long run's tokens, would bury everything else.
  const [cached, setCached] = useState<"all" | "new">("new");
  const [hover, setHover] = useState<string | null>(null);
  const keys = cached === "all" ? CLASS_KEYS : CLASS_KEYS.filter((k) => k !== "cacheRead");
  const config = Object.fromEntries(CLASS_KEYS.map((k) => [k, { label: CLASS_LABEL[k], color: CLASS_COLOR[k] }]));
  const empty = !rows.some((r) => r.tokens > 0);
  return (
    <Card className="min-w-0">
      <Head
        title="Tokens by day"
        sub={
          cached === "new"
            ? "Without cache reads: what each day sent fresh, wrote to the cache, and generated."
            : "Stacked by class. Click a day to look at it alone."
        }
      >
        <Seg
          label="Which tokens"
          value={cached}
          onChange={setCached}
          size="xs"
          options={[
            { id: "new", label: "Fresh", hint: "Leave out cache reads, which are most of a long run" },
            { id: "all", label: "With cache reads" },
          ]}
        />
      </Head>
      <CardContent>
        {empty ? (
          <Quiet>No requests in this range. A run's requests are counted when it ends.</Quiet>
        ) : (
          <>
            <ChartContainer config={config} className="h-52">
              <BarChart
                data={rows}
                margin={{ top: 8, right: 4, left: 0, bottom: 0 }}
                barCategoryGap="18%"
                onClick={(s) => {
                  const d = (s as { activeLabel?: string } | null)?.activeLabel;
                  if (d && onDay) onDay(String(d));
                }}
              >
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={6}
                  minTickGap={18}
                  tickFormatter={(d: string) => dayLabel(d)}
                />
                <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => fmtTokens(v)} />
                <Tooltip
                  cursor={{ radius: 4 }}
                  content={({ active, payload, label }) => {
                    const r = payload?.[0]?.payload as DayRow | undefined;
                    if (!active || !r) return null;
                    return (
                      <TipCard
                        title={dayLabel(String(label), { weekday: "short", month: "short", day: "numeric" })}
                        rows={[...keys].reverse().map((k) => ({
                          name: CLASS_LABEL[k],
                          value: fmtExact(r[k]),
                          color: CLASS_COLOR[k],
                          muted: hover != null && hover !== k,
                        }))}
                        foot={
                          <>
                            {fmtExact(keys.reduce((a, k) => a + r[k], 0))} tokens · {fmtExact(r.requests)} requests
                            {onDay ? " · click to filter" : ""}
                          </>
                        }
                      />
                    );
                  }}
                />
                {keys.map((k, i) => (
                  <Bar
                    key={k}
                    dataKey={k}
                    stackId="t"
                    fill={`var(--color-${k})`}
                    maxBarSize={24}
                    stroke="var(--card)"
                    strokeWidth={1}
                    radius={i === keys.length - 1 ? [4, 4, 0, 0] : 0}
                    className={onDay ? "cursor-pointer" : undefined}
                    animationDuration={450}
                  >
                    {rows.map((r) => (
                      <Cell
                        key={r.day}
                        className="transition-[fill-opacity] duration-200"
                        fillOpacity={(day && r.day !== day) || (hover && hover !== k) ? 0.3 : 1}
                      />
                    ))}
                  </Bar>
                ))}
              </BarChart>
            </ChartContainer>
            <HoverLegend
              className="mt-2"
              items={keys.map((k) => ({ key: k, label: CLASS_LABEL[k], color: CLASS_COLOR[k] }))}
              hover={hover}
              onHover={setHover}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** A legend whose entries highlight their series on the card while pointed at or focused. */
export function HoverLegend({
  items,
  hover,
  onHover,
  onPick,
  picked,
  className,
}: {
  items: { key: string; label: string; color: string; hint?: string }[];
  hover: string | null;
  onHover: (k: string | null) => void;
  onPick?: (k: string) => void;
  picked?: string | null;
  className?: string;
}) {
  return (
    <ul className={cn("flex flex-wrap gap-x-1 gap-y-0.5 text-xs text-muted-foreground", className)} onMouseLeave={() => onHover(null)}>
      {items.map((i) => (
        <li key={i.key}>
          <button
            type="button"
            title={i.hint}
            aria-pressed={onPick ? picked === i.key : undefined}
            onMouseEnter={() => onHover(i.key)}
            onFocus={() => onHover(i.key)}
            onBlur={() => onHover(null)}
            onClick={() => onPick?.(i.key)}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-[opacity,background-color] duration-200 hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
              hover && hover !== i.key && "opacity-45",
              picked === i.key && "bg-accent text-heading",
            )}
          >
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: i.color }} />
            {i.label}
          </button>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------------------------------------- heatmap
const HEAT = [16, 34, 55, 78, 100];
export function Heatmap({ cells, day, onDay }: { cells: Insights["heatmap"]; day?: string; onDay?: (d: string) => void }) {
  const [by, setBy] = useState<"runs" | "tokens">("runs");
  const v = (c: Insights["heatmap"][number]) => (by === "runs" ? c.runs : c.tokens);
  const values = cells
    .map(v)
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  const bin = (x: number) => {
    if (!x) return -1;
    const i = values.findIndex((y) => y >= x);
    return Math.min(HEAT.length - 1, Math.floor((i / Math.max(1, values.length)) * HEAT.length));
  };
  const first = cells[0] ? new Date(`${cells[0].day}T12:00:00`).getDay() : 0;
  // Monday-first rows; blank cells before the first day so each row is one weekday.
  const lead = (first + 6) % 7;
  const total = cells.reduce((a, c) => a + c.tokens, 0);
  const busiest = cells.reduce((a, c) => (v(c) > (a ? v(a) : 0) ? c : a), null as (typeof cells)[number] | null);
  const what = (c: Insights["heatmap"][number]) => (by === "runs" ? plural(c.runs, "run") : `${fmtTokens(c.tokens)} tokens`);
  return (
    <Card className="min-w-0">
      <Head
        title="Activity, 8 weeks"
        sub={
          busiest && v(busiest) ? (
            <>
              Busiest: {dayLabel(busiest.day, { weekday: "short", month: "short", day: "numeric" })}, {what(busiest)}
            </>
          ) : (
            "Per day."
          )
        }
      >
        <Seg
          label="Shade by"
          value={by}
          onChange={setBy}
          size="xs"
          options={[
            { id: "runs", label: "Runs", hint: "Runs and Radar's sessions that made requests that day" },
            { id: "tokens", label: "Tokens" },
          ]}
        />
      </Head>
      <CardContent>
        {!total ? (
          <Quiet>Nothing in the last eight weeks in this scope.</Quiet>
        ) : (
          <>
            <div className="flex gap-2 overflow-x-auto pt-1 pb-1">
              <div
                className="grid gap-[3px] font-mono text-[0.6rem] leading-none text-muted-foreground"
                style={{ gridTemplateRows: "repeat(7, 1rem)" }}
              >
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
                  <span key={d} className="flex h-full items-center">
                    {i % 2 ? "" : d}
                  </span>
                ))}
              </div>
              <div className="grid grid-flow-col gap-[3px]" style={{ gridTemplateRows: "repeat(7, 1rem)", gridAutoColumns: "1rem" }}>
                {Array.from({ length: lead }, (_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: empty cells that pad the first week; their position is all they are
                  <span key={`b${i}`} />
                ))}
                {cells.map((c) => {
                  const b = bin(v(c));
                  const label = `${dayLabel(c.day, { weekday: "short", month: "short", day: "numeric" })}: ${c.tokens ? `${plural(c.runs, "run")}, ${fmtTokens(c.tokens)} tokens, ${plural(c.requests, "request")}` : "nothing"}`;
                  return (
                    <Tip
                      key={c.day}
                      label={
                        <>
                          {label}
                          {onDay && c.tokens ? (
                            <span className="text-muted-foreground"> · {day === c.day ? "click to clear" : "click to filter"}</span>
                          ) : null}
                        </>
                      }
                    >
                      <button
                        type="button"
                        aria-label={label}
                        aria-pressed={day === c.day}
                        disabled={!onDay || !c.tokens}
                        onClick={() => onDay?.(c.day)}
                        className={cn(
                          "size-full rounded-[3px] transition-[transform,box-shadow,opacity] duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:scale-115 disabled:cursor-default",
                          b < 0 && "bg-muted",
                          day === c.day && "ring-2 ring-ring ring-offset-1 ring-offset-card",
                          day && day !== c.day && "opacity-50",
                        )}
                        style={b >= 0 ? { background: `color-mix(in oklab, ${chart(1)} ${HEAT[b]}%, var(--card))` } : undefined}
                      />
                    </Tip>
                  );
                })}
              </div>
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-[0.65rem] text-muted-foreground">
              less
              {HEAT.map((h) => (
                <span
                  key={h}
                  className="size-2.5 rounded-[2px]"
                  style={{ background: `color-mix(in oklab, ${chart(1)} ${h}%, var(--card))` }}
                />
              ))}
              more
              {onDay ? <span className="ml-auto">Click a day to filter.</span> : null}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- lists
export type ListRow = {
  key: string;
  label: ReactNode;
  value: number;
  text: ReactNode;
  sub?: ReactNode;
  title?: string;
  color?: string;
  onClick?: () => void;
  on?: boolean;
  mono?: boolean;
  hint?: string;
};

/** Rows with a thin proportional bar each; a row with an action is a button (Enter works). */
export function List({ rows, empty, className, limit = 50 }: { rows: ListRow[]; empty?: ReactNode; className?: string; limit?: number }) {
  if (!rows.length) return <Quiet className="min-h-20 py-5">{empty ?? "Nothing here."}</Quiet>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ol className={cn("flex flex-col", className)}>
      {rows.slice(0, limit).map((r) => {
        const body = (
          <>
            <div className="flex items-baseline gap-2">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[0.8rem]",
                  r.mono && "font-mono",
                  r.on ? "font-medium text-primary" : "text-heading",
                )}
                title={r.title}
              >
                {r.label}
              </span>
              <span className="font-mono text-xs text-heading tabular-nums">{r.text}</span>
            </div>
            <Meter className="mt-1" value={r.value} max={max} color={r.color} />
            {r.sub ? <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[0.65rem] text-muted-foreground">{r.sub}</div> : null}
          </>
        );
        return (
          <li key={r.key}>
            {r.onClick ? (
              <button
                type="button"
                onClick={r.onClick}
                aria-pressed={r.on}
                title={r.hint}
                className={cn(
                  "w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  r.on && "bg-accent hover:bg-accent",
                )}
              >
                {body}
              </button>
            ) : (
              <div className="px-2 py-1.5" title={r.hint}>
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A run in a list: its name links to its ticket's run view (or Radar's session). */
export function RunLink({ r, right }: { r: TopRun; right?: ReactNode }) {
  return (
    <a
      href={runHref(r)}
      className="group flex items-baseline gap-2 rounded-md px-2 py-1 text-foreground no-underline hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <span className="font-mono text-xs text-primary group-hover:underline">{runLabel(r)}</span>
      <span className="min-w-0 flex-1 truncate text-[0.7rem] text-muted-foreground" title={r.config ?? undefined}>
        {r.role ?? "?"} · {shortConfig(r.config)} · {plural(r.requests, "request")}
      </span>
      <span className="font-mono text-xs text-heading tabular-nums">{right ?? fmtTokens(r.tokens)}</span>
    </a>
  );
}

function TopRuns({ scope, since }: { scope: string; since: Insights["range"] }) {
  const q = useTopRuns(scope, since, 5);
  if (q.isLoading)
    return (
      <div className="flex flex-col gap-1 py-1">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-5" />
        ))}
      </div>
    );
  if (q.error) return <p className="px-2 py-1 text-xs text-destructive">{q.error.message}</p>;
  if (!q.data?.length) return <p className="px-2 py-1 text-xs text-muted-foreground">No runs.</p>;
  return (
    <ol className="flex flex-col">
      {q.data.map((r) => (
        <li key={r.key}>
          <RunLink r={r} />
        </li>
      ))}
    </ol>
  );
}

// ------------------------------------------------------------------------------------------------- Token Stats
/** What the tokens were, by category: the donut and its legend; a category opens what it was made of. */
export function TokenStats({ d, onPick, title = "Token stats" }: { d: Insights; onPick?: Pick; title?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<CatKey | null>(null);
  const c = d.categories;
  const t = d.totals;
  const slices: StatSlice[] = c.slices
    .filter((s) => c.split || s.key !== "schemas")
    .map((s) => {
      const k = s.key;
      const out = k === "reasoning" ? c.output.reasoning : k === "answers" ? c.output.answers : k === "tools" ? c.output.calls : 0;
      return {
        key: k,
        label: catLabel(k, c.split),
        value: s.tokens,
        color: CAT_COLOR[k],
        text: fmtTokens(s.tokens),
        estimated: s.estimated,
        hint: CAT_HINT[k],
        exact: `${fmtExact(s.tokens)} tokens`,
        sub: out ? `${fmtTokens(s.tokens - out)} held · ${fmtTokens(out)} written` : undefined,
      };
    });
  return (
    <Card className="min-w-0" onKeyDown={escCloses(() => setOpen(null))}>
      <Head
        title={
          <>
            {title} <Approx />
          </>
        }
        sub={
          <>
            Every request's window by what it held, plus what it wrote. The total is exact; the split is estimated (≈ characters ÷ 4, scaled
            to the total){c.covered < 0.999 ? `; ${pct(1 - c.covered)} of it is from before the ledger split by category` : ""}. Click a
            category for what it was made of.
          </>
        }
      />
      <CardContent>
        {!t.tokens ? (
          <Quiet>No tokens in this scope yet.</Quiet>
        ) : (
          <>
            <StatDonut
              slices={slices}
              center={{ value: fmtTokens(t.tokens), label: "tokens" }}
              hover={hover}
              onHover={setHover}
              open={open}
              onOpen={(k) => setOpen(k as CatKey | null)}
            />
            <Reveal open={open != null}>
              {open ? (
                <Panel
                  title={
                    <>
                      <span className="mr-1.5 inline-block size-2.5 rounded-full align-middle" style={{ background: CAT_COLOR[open] }} />
                      {catLabel(open, c.split)} ·{" "}
                      <span className="font-mono">≈{fmtTokens(c.slices.find((s) => s.key === open)?.tokens ?? 0)}</span>
                    </>
                  }
                  onClose={() => setOpen(null)}
                >
                  <CatBreakdown k={open} d={d} onPick={onPick} />
                </Panel>
              ) : null}
            </Reveal>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function CatBreakdown({ k, d, onPick }: { k: CatKey; d: Insights; onPick?: Pick }) {
  const [drill, setDrill] = useState<string | null>(null);
  const roleRows = (pickVal: (r: RoleRow) => number, text: (r: RoleRow) => ReactNode, sub?: (r: RoleRow) => ReactNode): ListRow[] =>
    d.roles
      .map((r) => ({
        key: r.role,
        label: r.role,
        value: pickVal(r),
        text: text(r),
        sub: sub?.(r),
        color: CAT_COLOR[k],
        onClick: onPick ? () => onPick("role", r.role) : undefined,
        hint: onPick ? `Only ${r.role}` : undefined,
      }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);
  const note = (
    <p className="mb-2 flex gap-1.5 text-xs text-muted-foreground">
      <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
      {CAT_HINT[k]}.
    </p>
  );
  if (k === "injected")
    return (
      <>
        {note}
        <SectionsBreakdown d={d} onPick={onPick} />
      </>
    );
  if (k === "skills") {
    const s = d.rankings.skillsSection;
    return (
      <>
        {note}
        {s.runs ? (
          <p className="mb-2 px-2 text-xs text-muted-foreground">
            Radar's skills section (the list of skills in its prompt):{" "}
            <span className="font-mono text-heading">≈{fmtTokens(s.tokens / s.runs)}</span> per run over {plural(s.runs, "run")}.
          </p>
        ) : null}
        <div className="plot-label px-2 text-muted-foreground">Skill files read on demand</div>
        <List rows={skillRows(d.rankings.skill)} empty="No skill was read on demand in this scope." className="max-h-64 overflow-y-auto" />
      </>
    );
  }
  if (k === "tools") {
    const tools = d.rankings.tool;
    if (drill) {
      const programs = d.rankings.program;
      return (
        <>
          <button
            type="button"
            onClick={() => setDrill(null)}
            className="mb-1 rounded-sm px-2 text-xs text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            ← All tools
          </button>
          <div className="plot-label px-2 text-muted-foreground">{drill}, by program</div>
          <List rows={toolRows(programs, "tokens")} empty="No programs recorded." className="max-h-64 overflow-y-auto" />
        </>
      );
    }
    return (
      <>
        {note}
        <List
          className="max-h-64 overflow-y-auto"
          empty="No tool calls in this scope."
          rows={toolRows(tools, "tokens").map((r) =>
            d.rankings.program.length && /^(bash|shell|exec|run_?command)$/i.test(r.key)
              ? {
                  ...r,
                  onClick: () => setDrill(r.key),
                  hint: "By program",
                  label: (
                    <>
                      {r.label} <span className="font-sans text-[0.7rem] text-primary">by program →</span>
                    </>
                  ),
                }
              : r,
          )}
        />
      </>
    );
  }
  // The rest: by role, what an average run spends on it.
  return (
    <>
      {note}
      {d.roles.length ? (
        <>
          <div className="plot-label px-2 text-muted-foreground">Per run, by role{onPick ? " (click to filter)" : ""}</div>
          <List
            rows={roleRows(
              (r) => r.perRun?.[k] ?? 0,
              (r) => <>≈{fmtTokens(r.perRun?.[k] ?? 0)}/run</>,
              (r) => (
                <>
                  <span>starts with ≈{fmtTokens(r.start?.[k] ?? 0)}</span>
                  <span>{plural(r.runs || r.sessions, r.runs ? "run" : "session")}</span>
                </>
              ),
            )}
            empty="No role spent any."
          />
        </>
      ) : (
        <p className="px-2 text-xs text-muted-foreground">No role breakdown in this scope.</p>
      )}
    </>
  );
}

/** Injected context: Radar's prompt sections, for a run (what its compile held), or by role (an average compile). */
function SectionsBreakdown({ d, onPick }: { d: Insights; onPick?: Pick }) {
  const withSections = d.roles.filter((r) => r.sections.length);
  const [role, setRole] = useState<string>("all");
  if (d.run) {
    const rows = d.run.sections.map((s) => ({
      key: s.key,
      label: s.key,
      value: s.tokens,
      text: <>≈{fmtTokens(s.tokens)}</>,
      color: CAT_COLOR.injected,
    }));
    return <List rows={rows} empty="This run's compiled prompt wasn't recorded." className="max-h-64 overflow-y-auto" />;
  }
  const r = withSections.find((x) => x.role === role);
  const rows: ListRow[] = r
    ? r.sections.map((s) => ({
        key: s.key,
        label: s.key,
        value: s.avgTokens,
        text: <>≈{fmtTokens(s.avgTokens)}/run</>,
        color: CAT_COLOR.injected,
      }))
    : d.rankings.section.map((s) => ({
        key: s.key,
        label: s.key,
        value: s.avgTokens,
        text: <>≈{fmtTokens(s.avgTokens)}/run</>,
        color: CAT_COLOR.injected,
        sub: (
          <>
            <span>
              {fmtTokens(s.tokens)} over {plural(s.runs, "run")}
            </span>
            {s.avgItems != null ? <span>{s.avgItems} items on average</span> : null}
          </>
        ),
      }));
  return (
    <>
      {withSections.length > 1 ? (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 px-2">
          <Seg
            label="Whose sections"
            value={role}
            onChange={setRole}
            size="xs"
            options={[{ id: "all", label: "All roles" }, ...withSections.map((x) => ({ id: x.role, label: x.role }))]}
          />
          {r && onPick ? (
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => onPick("role", r.role)}>
              Filter the page to {r.role}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="plot-label px-2 text-muted-foreground">Radar's prompt, by section (average per run)</div>
      <List rows={rows} empty="No compiled prompt recorded in this scope." className="max-h-64 overflow-y-auto" />
    </>
  );
}

const skillRows = (rows: SkillRow[]): ListRow[] =>
  rows.map((s) => ({
    key: s.key,
    label: s.key,
    mono: true,
    value: s.tokens,
    text: <>≈{fmtTokens(s.tokens)}</>,
    color: CAT_COLOR.skills,
    sub: (
      <>
        <span>{plural(s.loads, "load")}</span>
        <span>{plural(s.runs, "run")}</span>
        {s.failed ? <span className="text-destructive">{s.failed} failed</span> : null}
      </>
    ),
  }));
const toolRows = (rows: ToolRow[], by: "tokens" | "ms" | "calls"): ListRow[] =>
  rows.map((r) => ({
    key: r.key,
    label: r.key,
    mono: true,
    title: r.key,
    value: by === "ms" ? r.ms : by === "calls" ? r.calls : r.tokens,
    color: by === "ms" ? TIME2_COLOR.toolRuns : CAT_COLOR.tools,
    text: by === "ms" ? fmtMs(r.ms) : by === "calls" ? fmtExact(r.calls) : <>≈{fmtTokens(r.tokens)}</>,
    sub: (
      <>
        {by !== "calls" ? <span>{plural(r.calls, "call")}</span> : <span>≈{fmtTokens(r.tokens)}</span>}
        <span>avg {fmtMs(r.ms / Math.max(1, r.calls))}</span>
        {by === "ms" ? <span>longest {fmtMs(r.maxMs)}</span> : <span>{fmtMs(r.ms)}</span>}
        {r.failed ? <span className="text-destructive">{r.failed} failed</span> : null}
      </>
    ),
  }));

// ------------------------------------------------------------------------------------------------- Timing Stats
const TIME_HINT: Record<TimeKey, string> = {
  ttft: "Waiting for each request's first token (measured)",
  reasoning: "Generating thinking: each request's generating time × its thinking share of the output (≈)",
  answers: "Generating text: the rest of the generating time (≈)",
  toolArgs: "Generating tool calls' arguments: generating time × their share of the output (≈)",
  toolRuns: "Tools running, measured from call to result (parallel calls each count)",
  overhead: "Active time not in a model call or a tool: the harness, hooks, waiting on the gate (≈)",
};
export function TimingStats({ d, onPick }: { d: Insights; onPick?: Pick }) {
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<TimeKey | null>(null);
  const t = d.totals;
  const tm = d.time;
  const slices: StatSlice[] = tm.slices.map((s) => ({
    key: s.key,
    label: s.label,
    value: s.ms,
    color: TIME2_COLOR[s.key],
    text: fmtMs(s.ms),
    estimated: s.estimated,
    hint: TIME_HINT[s.key],
    exact: `${fmtExact(s.ms)} ms`,
    sub: s.count ? `${fmtExact(s.count)} ${s.unit}` : undefined,
  }));
  return (
    <Card className="min-w-0" onKeyDown={escCloses(() => setOpen(null))}>
      <Head
        title="Timing stats"
        sub={
          <>
            Active agent time, {fmtMs(t.activeMs)}: the model (first token, then generating, split by what it wrote ≈), tools running, and
            the rest.
            {t.ttftKnown < t.requests ? ` Time to first token is known for ${pct(share(t.ttftKnown, t.requests))} of requests.` : ""}
          </>
        }
      >
        {tm.tps != null ? (
          <span
            className="rounded-md border px-2 py-0.5 font-mono text-xs text-heading"
            title="Output tokens per second of generating, over requests whose rate is plausible (≤ 1000/s)"
          >
            <span className="text-muted-foreground">TPS</span> {tm.tps}
          </span>
        ) : null}
      </Head>
      <CardContent>
        {!t.activeMs ? (
          <Quiet>No agent time in this scope yet.</Quiet>
        ) : (
          <>
            <StatDonut
              slices={slices}
              center={{ value: fmtMs(t.activeMs), label: "active" }}
              hover={hover}
              onHover={setHover}
              open={open}
              onOpen={(k) => setOpen(k as TimeKey | null)}
            />
            <Reveal open={open != null}>
              {open ? (
                <Panel
                  title={
                    <>
                      <span className="mr-1.5 inline-block size-2.5 rounded-full align-middle" style={{ background: TIME2_COLOR[open] }} />
                      {tm.slices.find((s) => s.key === open)?.label} ·{" "}
                      <span className="font-mono">{fmtMs(tm.slices.find((s) => s.key === open)?.ms ?? 0)}</span>
                    </>
                  }
                  onClose={() => setOpen(null)}
                >
                  <p className="mb-2 flex gap-1.5 text-xs text-muted-foreground">
                    <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
                    {TIME_HINT[open]}.
                  </p>
                  {open === "toolRuns" ? (
                    <>
                      <div className="plot-label px-2 text-muted-foreground">By what they do</div>
                      <List
                        rows={tm.families.map((f) => ({
                          key: f.key,
                          label: f.label,
                          value: f.ms,
                          text: fmtMs(f.ms),
                          color: TIME_COLOR[f.key],
                        }))}
                      />
                      <div className="mt-2 plot-label px-2 text-muted-foreground">Slowest programs</div>
                      <List rows={toolRows(d.rankings.slowest, "ms")} limit={8} />
                    </>
                  ) : open === "overhead" ? (
                    <p className="px-2 text-xs text-muted-foreground">
                      Overhead is what's left of active time ({fmtMs(t.activeMs)}) after model calls ({fmtMs(t.modelMs)}) and tool runs (
                      {fmtMs(t.toolMs)}). Parallel tool calls each count, so it can read as zero on a busy run.
                    </p>
                  ) : (
                    <>
                      <div className="plot-label px-2 text-muted-foreground">Model time by role{onPick ? " (click to filter)" : ""}</div>
                      <List
                        rows={d.roles
                          .filter((r) => r.modelMs > 0)
                          .sort((a, b) => b.modelMs - a.modelMs)
                          .map((r) => ({
                            key: r.role,
                            label: r.role,
                            value: r.modelMs,
                            text: fmtMs(r.modelMs),
                            color: TIME2_COLOR[open],
                            onClick: onPick ? () => onPick("role", r.role) : undefined,
                            sub: (
                              <>
                                <span>{plural(r.requests, "request")}</span>
                                <span>tools {fmtMs(r.toolMs)}</span>
                              </>
                            ),
                          }))}
                        empty="No role breakdown in this scope."
                      />
                    </>
                  )}
                </Panel>
              ) : null}
            </Reveal>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- roles
/** What each role starts with (its first request, averaged) or spends per run, by category, one row each. A row's
 *  name narrows the page to the role; its chevron opens Radar's sections in it and its costliest runs. */
export function RolesCard({
  roles,
  split,
  active,
  onPick,
  scope,
  since,
}: {
  roles: RoleRow[];
  split: boolean;
  active?: string;
  onPick?: Pick;
  scope: string;
  since: Insights["range"];
}) {
  const [mode, setMode] = useState<"start" | "run">("start");
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<CatKey | null>(null);
  const val = useCallback((r: RoleRow) => (mode === "start" ? r.start : r.perRun), [mode]);
  const rows = useMemo(
    () =>
      roles
        .filter((r) => val(r))
        .sort((a, b) => (sortBy ? (val(b)?.[sortBy] ?? 0) - (val(a)?.[sortBy] ?? 0) : sumCats(val(b)) - sumCats(val(a)))),
    [roles, val, sortBy],
  );
  const max = Math.max(1, ...rows.map((r) => sumCats(val(r))));
  const keys = CAT_KEYS.filter((k) => split || k !== "schemas");
  return (
    <Card className="min-w-0" onKeyDown={escCloses(() => setOpen(null))}>
      <Head
        title={
          <>
            What each role starts with <Approx />
          </>
        }
        sub={
          mode === "start"
            ? "Each role's first request, averaged over its sessions: what it pays before it does anything. Point at a segment for its size; open a role for Radar's sections and its costliest runs."
            : "Everything an average run of each role put through its windows and wrote, by category."
        }
      >
        <Seg
          label="Show"
          value={mode}
          onChange={setMode}
          size="xs"
          options={[
            { id: "start", label: "Starts with" },
            { id: "run", label: "Per run" },
          ]}
        />
      </Head>
      <CardContent className="pt-3">
        {!rows.length ? (
          <Quiet>No role's requests are split by category in this scope yet.</Quiet>
        ) : (
          <>
            <div className="hidden grid-cols-[7.5rem_minmax(0,1fr)_4.5rem_4.5rem_1.5rem] gap-3 px-2 pb-1 font-mono text-[0.6rem] tracking-wider text-muted-foreground uppercase sm:grid">
              <span>Role</span>
              <span />
              <span className="text-right">{mode === "start" ? "Avg start" : "Avg/run"}</span>
              <span className="text-right">Total</span>
              <span />
            </div>
            <ol className="flex flex-col">
              {rows.map((r) => {
                const c = val(r) as Cats;
                const on = open === r.role;
                const injectedDetail = r.sections.length ? (
                  <span>
                    {r.sections
                      .slice(0, 3)
                      .map((s) => `${s.key} ≈${fmtTokens(s.avgTokens)}`)
                      .join(" · ")}
                  </span>
                ) : undefined;
                return (
                  <li key={r.role} className={cn("rounded-lg transition-colors", on && "bg-muted/50")}>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_1.5rem] items-center gap-x-3 gap-y-1 px-2 py-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)_4.5rem_4.5rem_1.5rem]">
                      <button
                        type="button"
                        onClick={() => onPick?.("role", r.role)}
                        disabled={!onPick}
                        aria-pressed={active === r.role}
                        title={onPick ? (active === r.role ? "Remove this filter" : `Only ${r.role}`) : undefined}
                        className={cn(
                          "min-w-0 truncate rounded-sm text-left text-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none enabled:hover:text-primary enabled:hover:underline",
                          active === r.role ? "font-medium text-primary" : "text-heading",
                        )}
                      >
                        {r.role}
                      </button>
                      <span className="text-right font-mono text-xs text-heading tabular-nums sm:hidden">≈{fmtTokens(sumCats(c))}</span>
                      <button
                        type="button"
                        onClick={() => setOpen(on ? null : r.role)}
                        aria-expanded={on}
                        aria-label={`${on ? "Close" : "Open"} ${r.role}`}
                        className="col-start-3 row-start-1 flex size-6 items-center justify-center rounded-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none sm:col-start-5"
                      >
                        <Chevron open={on} />
                      </button>
                      <SegBar
                        className="col-span-3 sm:col-span-1 sm:col-start-2 sm:row-start-1"
                        of={max}
                        hover={hover}
                        onHover={setHover}
                        parts={keys.map((k) => ({
                          key: k,
                          value: c[k] ?? 0,
                          color: CAT_COLOR[k],
                          label: catLabel(k, split),
                          detail: k === "injected" ? injectedDetail : undefined,
                        }))}
                      />
                      <span className="hidden text-right font-mono text-xs text-heading tabular-nums sm:block">
                        ≈{fmtTokens(sumCats(c))}
                      </span>
                      <span
                        className="hidden text-right font-mono text-xs text-muted-foreground tabular-nums sm:block"
                        title={`${fmtExact(r.tokens)} tokens over ${plural(r.runs, "run")}, ${plural(r.sessions, "session")}`}
                      >
                        {fmtTokens(r.tokens)}
                      </span>
                    </div>
                    <Reveal open={on}>
                      <div className="grid gap-4 px-2 pt-1 pb-3 sm:grid-cols-2">
                        <div className="min-w-0">
                          <div className="plot-label text-muted-foreground">Radar's sections it starts with</div>
                          <List
                            rows={r.sections.map((s) => ({
                              key: s.key,
                              label: s.key,
                              value: s.avgTokens,
                              text: <>≈{fmtTokens(s.avgTokens)}</>,
                              color: CAT_COLOR.injected,
                            }))}
                            empty="No compiled prompt recorded."
                            className="-mx-2"
                            limit={12}
                          />
                          <div className="mt-1 flex flex-wrap gap-x-3 font-mono text-[0.65rem] text-muted-foreground">
                            <span>
                              {plural(r.runs, "run")} · {plural(r.sessions, "session")}
                            </span>
                            <span>model {fmtMs(r.modelMs)}</span>
                            <span>tools {fmtMs(r.toolMs)}</span>
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="plot-label text-muted-foreground">Costliest runs</div>
                          {r.costliest.length ? (
                            <ol className="-mx-2">
                              {r.costliest.map((x) => (
                                <li key={x.key}>
                                  <RunLink r={x} />
                                </li>
                              ))}
                            </ol>
                          ) : (
                            <TopRuns scope={scopeString({ ...parseScope(scope), role: r.role })} since={since} />
                          )}
                        </div>
                      </div>
                    </Reveal>
                  </li>
                );
              })}
            </ol>
            <HoverLegend
              className="mt-2"
              hover={hover}
              onHover={setHover}
              picked={sortBy}
              onPick={(k) => setSortBy(sortBy === k ? null : (k as CatKey))}
              items={keys.map((k) => ({
                key: k,
                label: catLabel(k, split),
                color: CAT_COLOR[k],
                hint: `${CAT_HINT[k]}. Click to sort the roles by it.`,
              }))}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- rankings
/** One ranking row that narrows the page (its name) and opens its costliest runs (its chevron). */
function RankItem({
  dim,
  r,
  max,
  total,
  on,
  onPick,
  scope,
  since,
}: {
  dim: Dim;
  r: RankRow;
  max: number;
  total: number;
  on: boolean;
  onPick?: Pick;
  scope: string;
  since: Insights["range"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <li
      className={cn("rounded-md transition-colors", open && "bg-muted/50")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          onClick={() => onPick?.(dim, r.key)}
          disabled={!onPick}
          aria-pressed={on}
          title={onPick ? (on ? "Remove this filter" : `Only ${keyLabel(dim, r.key)}`) : r.key}
          className={cn(
            "min-w-0 flex-1 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none enabled:hover:bg-muted",
            on && "bg-accent enabled:hover:bg-accent",
          )}
        >
          <div className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-[0.8rem]", on ? "font-medium text-primary" : "text-heading")} title={r.key}>
              <span className={cn(isUnattributed(r.key) && dim !== "repo" && "text-muted-foreground italic")}>{keyLabel(dim, r.key)}</span>
            </span>
            <span className="font-mono text-xs text-heading tabular-nums">{fmtTokens(r.tokens)}</span>
            <span className="w-9 text-right font-mono text-[0.65rem] text-muted-foreground tabular-nums">
              {pct(share(r.tokens, total))}
            </span>
          </div>
          <Meter className="mt-1" value={r.tokens} max={max} />
          <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[0.65rem] text-muted-foreground">
            <span>{plural(r.runs, "run")}</span>
            <span>{r.perFinished != null ? `${fmtTokens(r.perFinished)}/done` : "none done"}</span>
            <span>model {fmtMs(r.modelMs)}</span>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={`${open ? "Close" : "Open"} ${keyLabel(dim, r.key)}'s costliest runs`}
          title="Costliest runs"
          className="mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <Chevron open={open} />
        </button>
      </div>
      <Reveal open={open}>
        <div className="pb-1.5 pl-1">
          <div className="plot-label px-2 pt-1 text-muted-foreground">Costliest runs</div>
          <TopRuns scope={scopeString({ ...parseScope(scope), [dim]: r.key })} since={since} />
          <div className="flex flex-wrap gap-x-3 px-2 font-mono text-[0.65rem] text-muted-foreground">
            <span>{plural(r.requests, "request")}</span>
            <span>tools {fmtMs(r.toolMs)}</span>
            <span>{fmtTokens(r.cacheRead)} cached</span>
            <span>{fmtTokens(r.output)} out</span>
          </div>
        </div>
      </Reveal>
    </li>
  );
}

const SCROLL = "max-h-72 overflow-y-auto overscroll-contain [scrollbar-width:thin] pr-1";

export function Ranking({
  title,
  dims,
  d,
  active,
  onPick,
}: {
  title: string;
  dims: Dim[];
  d: Insights;
  active: Partial<Record<Dim, string>>;
  onPick?: Pick;
}) {
  const [dim, setDim] = useState<Dim>(dims[0] as Dim);
  const rows: RankRow[] = d.rankings[dim];
  const max = Math.max(1, ...rows.map((r) => r.tokens));
  const total = rows.reduce((a, r) => a + r.tokens, 0);
  return (
    <Card className="flex min-w-0 flex-col">
      <Head title={title}>
        {dims.length > 1 ? (
          <Seg label="Rank by" value={dim} onChange={setDim} options={dims.map((x) => ({ id: x, label: DIM_LABEL[x] }))} size="xs" />
        ) : null}
      </Head>
      <CardContent className="flex-1 pt-2">
        {!rows.length ? (
          <Quiet>Nothing to rank.</Quiet>
        ) : (
          <ol className={SCROLL}>
            {rows.map((r) => (
              <RankItem
                key={r.key}
                dim={dim}
                r={r}
                max={max}
                total={total}
                on={active[dim] === r.key}
                onPick={onPick}
                scope={d.scope}
                since={d.range}
              />
            ))}
          </ol>
        )}
        {onPick && rows.length ? (
          <p className="mt-2 text-[0.65rem] text-muted-foreground">A row narrows the page; its arrow opens the costliest runs.</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Skill files the agents read on demand, by how often. */
export function SkillLoads({ d }: { d: Insights }) {
  const rows = d.rankings.skill;
  const s = d.rankings.skillsSection;
  return (
    <Card className="flex min-w-0 flex-col">
      <Head title="Skill loads" />
      <CardContent className="flex-1 pt-2">
        <List
          rows={skillRows(rows).sort((a, b) => b.value - a.value)}
          className={SCROLL}
          empty={
            <>
              No skill read on demand in this scope.
              {s.runs ? <> The skills list in Radar's prompt was ≈{fmtTokens(s.tokens / s.runs)} a run.</> : null}
            </>
          }
        />
        {rows.length && s.runs ? (
          <p className="mt-2 text-[0.65rem] text-muted-foreground">
            Plus the skills list in Radar's prompt: ≈{fmtTokens(s.tokens / s.runs)} on each of {plural(s.runs, "run")}.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Tool calls, by tokens (≈) or by count; a tool opens its details in place. */
export function ToolCalls({ d }: { d: Insights }) {
  const [by, setBy] = useState<"calls" | "tokens">("calls");
  const rows = [...d.rankings.tool].sort((a, b) => (by === "calls" ? b.calls - a.calls : b.tokens - a.tokens));
  return (
    <Card className="flex min-w-0 flex-col">
      <Head title="Tool calls">
        <Seg
          label="Rank tools by"
          value={by}
          onChange={setBy}
          size="xs"
          options={[
            { id: "calls", label: "Calls" },
            { id: "tokens", label: "Tokens", hint: "Arguments and results, ≈ characters ÷ 4" },
          ]}
        />
      </Head>
      <CardContent className="flex-1 pt-2">
        <List rows={toolRows(rows, by)} className={SCROLL} empty="No tool calls in this scope." />
      </CardContent>
    </Card>
  );
}

/** Shell commands by program: what ran, how often, how long. */
export function Commands({ d }: { d: Insights }) {
  const [by, setBy] = useState<"calls" | "ms">("calls");
  const rows = [...d.rankings.program].sort((a, b) => (by === "calls" ? b.calls - a.calls : b.ms - a.ms));
  return (
    <Card className="flex min-w-0 flex-col">
      <Head title="Command executions">
        <Seg
          label="Rank commands by"
          value={by}
          onChange={setBy}
          size="xs"
          options={[
            { id: "calls", label: "Runs" },
            { id: "ms", label: "Time" },
          ]}
        />
      </Head>
      <CardContent className="flex-1 pt-2">
        <List rows={toolRows(rows, by === "ms" ? "ms" : "calls")} className={SCROLL} empty="No shell commands in this scope." />
      </CardContent>
    </Card>
  );
}
