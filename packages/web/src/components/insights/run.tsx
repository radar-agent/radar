// One run's cards (a ticket's page, or one of Radar's own sessions in Insights): its tokens and time as the page draws
// them, the context it holds now against the model's window, how that context grew step by step, and its wall clock.
// Pointing at a category anywhere on the run highlights it everywhere on it; a step (a click on the timeline, or the
// arrow keys on it) opens that request: what its window held, how long it took, the tool calls it made and what
// happened there. Escape closes it.
import { ChevronLeftIcon, ChevronRightIcon, InfoIcon } from "lucide-react";
import { Fragment, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { ChartContainer, TipCard } from "@/components/ui/chart";
import {
  CAT_COLOR,
  CAT_HINT,
  CAT_KEYS,
  type CatKey,
  type Cats,
  catLabel,
  chart,
  fmtExact,
  fmtMs,
  fmtTokens,
  type Insights,
  type Marker,
  pct,
  type RunDetail,
  type RunRequest,
  type RunSummary,
  type RunTool,
  STRIP_COLOR,
  type StripPart,
  share,
  shortConfig,
  TIME2_COLOR,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { type Pick, TimingStats, TokenStats } from "./overview";
import { Approx, Fade, Head, Panel, Quiet, Reveal, Seg, SegBar } from "./parts";

const UNSPLIT = "var(--muted-foreground)";
const time = (ms: number, sec = true) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(sec ? { second: "2-digit" } : {}) });
const plural = (n: number, one: string, many = `${one}s`) => `${fmtExact(n)} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------------------------------------- run picker
export function RunPicker({ runs, value, onChange }: { runs: RunSummary[]; value: string; onChange: (key: string) => void }) {
  const move = (e: KeyboardEvent, i: number) => {
    const next = e.key === "ArrowRight" ? runs[i + 1] : e.key === "ArrowLeft" ? runs[i - 1] : null;
    if (next) {
      e.preventDefault();
      onChange(`${next.ticket}#${next.epoch}`);
      (e.currentTarget.parentElement?.children[i + (e.key === "ArrowRight" ? 1 : -1)] as HTMLElement | undefined)?.focus();
    }
  };
  return (
    <div role="radiogroup" aria-label="Run" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      {runs.map((r, i) => {
        const k = `${r.ticket}#${r.epoch}`;
        const on = k === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a card-sized option in a roving-tabindex radiogroup (the WAI-ARIA radio pattern); a native radio can't hold this content
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(k)}
            onKeyDown={(e) => move(e, i)}
            className={cn(
              "min-w-44 shrink-0 rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
              on && "border-primary/70 bg-accent",
            )}
          >
            <div className="flex items-baseline gap-2">
              <span className={cn("font-mono text-xs", on ? "text-primary" : "text-heading")}>#{r.epoch}</span>
              <span className="text-xs text-heading">
                {r.kind === "round" ? "PR round" : r.kind === "stepback" ? "step-back" : r.kind === "gate" ? "review" : "run"}
              </span>
              <span className="ml-auto font-mono text-xs text-heading tabular-nums">{fmtTokens(r.tokens)}</span>
            </div>
            <div className="mt-0.5 truncate font-mono text-[0.65rem] text-muted-foreground" title={r.config ?? undefined}>
              {r.role} · {shortConfig(r.config)}
            </div>
            <div className="truncate text-[0.65rem] text-muted-foreground">
              {new Date(r.started).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} ·{" "}
              {fmtMs(r.ended - r.started)} · {r.requests} req
            </div>
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- steps
type Step = {
  i: number;
  first: RunRequest;
  last: RunRequest;
  reqs: RunRequest[];
  gate: boolean;
  cats: Cats | null;
  context: number;
  delta: Cats | null;
  deltaContext: number;
  ms: number;
  ttft: number;
  gen: number;
  output: number;
  tps: number | null;
  cache: number;
  tools: number;
  marks: (Marker & { i: number })[];
};

/** The run's own thread (the session with the most requests), or every non-subagent request with the gate's. */
function stepsOf(run: RunDetail, thread: "worker" | "all", by: "step" | "turn"): Step[] {
  const counts = new Map<string, number>();
  for (const r of run.requests) if (!r.sub && r.kind !== "gate") counts.set(r.session, (counts.get(r.session) ?? 0) + 1);
  const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const rows = run.requests.filter((r) => !r.sub && (thread === "all" || r.session === main)).sort((a, b) => a.at - b.at);
  // A turn ends where the model answered without calling a tool: the agent's reply to what it was given.
  const groups: RunRequest[][] = [];
  for (const r of rows) {
    const g = groups.at(-1);
    if (by === "step" || !g || (g.at(-1) as RunRequest).tools === 0 || (g.at(-1) as RunRequest).session !== r.session) groups.push([r]);
    else g.push(r);
  }
  const out: Step[] = [];
  let prev: Step | null = null;
  for (const [n, g] of groups.entries()) {
    const first = g[0] as RunRequest;
    const last = g.at(-1) as RunRequest;
    const ms = g.reduce((a, r) => a + (r.ms ?? 0), 0);
    const ttft = g.reduce((a, r) => a + (r.ttftMs ?? 0), 0);
    const gen = g.reduce((a, r) => a + Math.max(0, (r.ms ?? 0) - (r.ttftMs ?? 0)), 0);
    const output = g.reduce((a, r) => a + r.output, 0);
    const tps = gen > 0 && (output * 1000) / gen <= 1000 ? (output * 1000) / gen : null;
    const cats = last.cats;
    const same = prev && prev.last.session === last.session;
    const delta = cats
      ? (Object.fromEntries(CAT_KEYS.map((k) => [k, Math.max(0, (cats[k] ?? 0) - (same && prev?.cats ? (prev.cats[k] ?? 0) : 0))])) as Cats)
      : null;
    const s: Step = {
      i: n + 1,
      first,
      last,
      reqs: g,
      gate: last.kind === "gate",
      cats,
      context: last.context,
      delta,
      deltaContext: Math.max(0, last.context - (same ? (prev?.context ?? 0) : 0)),
      ms,
      ttft,
      gen,
      output,
      tps,
      cache: last.context ? last.cacheRead / last.context : 0,
      tools: g.reduce((a, r) => a + r.tools, 0),
      marks: [],
    };
    out.push(s);
    prev = s;
  }
  for (const m of run.markers) {
    const s = out.find((x) => x.last.at + (x.last.ms ?? 0) >= m.at - 1000) ?? out.at(-1);
    if (s) s.marks.push({ ...m, i: s.i });
  }
  return out;
}

const MARK: Record<Marker["kind"], { short: string; color: string }> = {
  compaction: { short: "compact", color: "var(--color-status-failed, var(--destructive))" },
  round: { short: "round", color: chart(4) },
  review: { short: "review", color: chart(5) },
  jump: { short: "jump", color: chart(2) },
  run: { short: "run", color: "var(--muted-foreground)" },
  skill: { short: "skill", color: CAT_COLOR.skills },
};

// ------------------------------------------------------------------------------------------------- current context
/** The last request's window against the model's: a tall bar by category (≈), the auto-compaction point marked and
 *  the headroom past it hatched when the harness says where it compacts (or the run's own history shows it). */
export function CurrentContext({
  run,
  hover,
  onHover,
  onStep,
  steps,
}: {
  run: RunDetail;
  hover: string | null;
  onHover: (k: string | null) => void;
  onStep: (i: number) => void;
  steps: Step[];
}) {
  const [open, setOpen] = useState<CatKey | null>(null);
  const c = run.current;
  if (!c) return null;
  const scale = Math.max(run.window ?? c.context, c.context);
  const cats = c.cats;
  const parts = cats
    ? CAT_KEYS.filter((k) => cats[k] > 0).map((k) => ({ key: k, value: cats[k], color: CAT_COLOR[k], label: catLabel(k) }))
    : [{ key: "unsplit", value: c.context, color: UNSPLIT, label: "Not split (recorded before categories)" }];
  const compactX = run.compactAt && run.window ? run.compactAt / scale : null;
  const free = run.window ? Math.max(0, run.window - c.context) : null;
  // A category's biggest additions: the steps that grew it most.
  const growth = open
    ? steps
        .filter((s) => s.delta && s.delta[open] > 0)
        .sort((a, b) => (b.delta?.[open] ?? 0) - (a.delta?.[open] ?? 0))
        .slice(0, 6)
    : [];
  return (
    <Card className="min-w-0" onKeyDown={(e) => e.key === "Escape" && setOpen(null)}>
      <Head
        title={
          <>
            Current context <Approx />
          </>
        }
        sub={
          run.window ? (
            <>
              The last request held <span className="text-heading">{fmtTokens(c.context)}</span> of {shortConfig(run.config)}'s{" "}
              {fmtTokens(run.window)} window ({pct(c.context / run.window, 1)}){free != null ? `, ${fmtTokens(free)} free` : ""}.
            </>
          ) : (
            <>
              The last request held {fmtTokens(c.context)}. The catalog doesn't list this model's window, so the bar is the context itself.
            </>
          )
        }
      />
      <CardContent>
        <div className="relative">
          <SegBar
            tall
            parts={parts}
            of={scale}
            hover={hover}
            onHover={onHover}
            onPick={(k) => setOpen(k === "unsplit" ? null : (k as CatKey))}
          >
            {compactX != null ? (
              <div
                className="pointer-events-none absolute inset-y-0 right-0 border-l-2 border-dashed border-foreground/50"
                style={{
                  left: `${compactX * 100}%`,
                  backgroundImage:
                    "repeating-linear-gradient(45deg, color-mix(in oklab, var(--muted-foreground) 35%, transparent) 0 2px, transparent 2px 7px)",
                }}
              />
            ) : null}
          </SegBar>
          {compactX != null ? (
            <div
              className="pointer-events-none absolute -top-0.5 -translate-x-1/2 -translate-y-full rounded-sm bg-popover px-1 font-mono text-[0.6rem] text-muted-foreground"
              style={{ left: `${compactX * 100}%` }}
            >
              compacts at {fmtTokens(run.compactAt as number)}
            </div>
          ) : null}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[0.65rem] text-muted-foreground">
          <span>0</span>
          <span>{fmtTokens(scale)}</span>
        </div>
        <ul className="mt-2 grid grid-cols-1 gap-x-4 gap-y-0 text-xs min-[440px]:grid-cols-2" onMouseLeave={() => onHover(null)}>
          {parts.map((p) => (
            <li key={p.key}>
              <button
                type="button"
                aria-expanded={open === p.key}
                disabled={p.key === "unsplit"}
                title={CAT_HINT[p.key as CatKey]}
                onMouseEnter={() => onHover(p.key)}
                onFocus={() => onHover(p.key)}
                onBlur={() => onHover(null)}
                onClick={() => setOpen(open === p.key ? null : (p.key as CatKey))}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-1.5 py-0.5 text-left transition-[opacity,background-color] duration-200 hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  hover && hover !== p.key && "opacity-45",
                  open === p.key && "bg-accent",
                )}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                <span className="font-mono text-heading tabular-nums">≈{fmtTokens(p.value)}</span>
                <span className="w-10 text-right font-mono text-[0.65rem] text-muted-foreground tabular-nums">
                  {pct(share(p.value, c.context))}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <Reveal open={open != null}>
          {open ? (
            <Panel title={<>Where {catLabel(open).toLowerCase()} grew</>} onClose={() => setOpen(null)}>
              {open === "injected" && run.sections.length ? (
                <p className="mb-2 text-xs text-muted-foreground">
                  Radar's prompt:{" "}
                  {run.sections
                    .slice(0, 6)
                    .map((s) => `${s.key} ≈${fmtTokens(s.tokens)}`)
                    .join(" · ")}
                </p>
              ) : null}
              {growth.length ? (
                <ol className="flex flex-col">
                  {growth.map((s) => (
                    <li key={s.i}>
                      <button
                        type="button"
                        onClick={() => onStep(s.i)}
                        className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        <span className="font-mono text-primary">step {s.i}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {time(s.first.at)}
                          {s.tools ? ` · ${plural(s.tools, "tool call")}` : ""}
                          {s.marks.length ? ` · ${s.marks.map((m) => m.label).join(", ")}` : ""}
                        </span>
                        <span className="font-mono text-heading tabular-nums">+{fmtTokens(s.delta?.[open] ?? 0)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-xs text-muted-foreground">It didn't grow step to step: it was there from the first request.</p>
              )}
            </Panel>
          ) : null}
        </Reveal>
        <p className="mt-3 flex gap-1.5 text-xs text-muted-foreground">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
          {run.compactAt
            ? run.compactSource === "harness"
              ? "The hatched end is past the point where the harness compacts on its own (its setting)."
              : "The hatched end is past where runs on this configuration were seen to compact on their own (the fullest window before a compaction)."
            : "Nothing says where this harness compacts on its own, so no point is drawn; the compactions it made are marked on the timeline."}
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- timeline
type Lane = "duration" | "throughput" | "cache";
const LANE_LABEL: Record<Lane, string> = { duration: "Duration", throughput: "Throughput", cache: "Cache" };
const Y_W = 44;
const M = { top: 4, right: 12, left: 0, bottom: 0 };

export function ContextTimeline({
  run,
  steps,
  by,
  setBy,
  thread,
  setThread,
  hover,
  onHover,
  sel,
  onSel,
}: {
  run: RunDetail;
  steps: Step[];
  by: "step" | "turn";
  setBy: (b: "step" | "turn") => void;
  thread: "worker" | "all";
  setThread: (t: "worker" | "all") => void;
  hover: string | null;
  onHover: (k: string | null) => void;
  sel: number | null;
  onSel: (i: number | null) => void;
}) {
  const [mode, setMode] = useState<"total" | "delta">("total");
  const [lane, setLane] = useState<Lane>("duration");
  const [mark, setMark] = useState<string | null>(null);
  const sub = run.requests.filter((r) => r.sub).length;
  const gate = run.requests.some((r) => r.kind === "gate" && !r.sub);
  const anyUnsplit = steps.some((s) => !s.cats);
  const keys = CAT_KEYS.filter((k) => steps.some((s) => (s.cats?.[k] ?? 0) > 0));
  const n = steps.length;
  const data = useMemo(
    () =>
      steps.map((s) => {
        const c = mode === "total" ? s.cats : s.delta;
        return {
          x: s.i,
          ...Object.fromEntries(CAT_KEYS.map((k) => [k, c?.[k] ?? 0])),
          unsplit: c ? 0 : mode === "total" ? s.context : s.deltaContext,
          ttft: s.ttft,
          gen: s.gen,
          tps: s.tps ?? null,
          cache: s.cache,
        };
      }),
    [steps, mode],
  );
  const config = {
    ...Object.fromEntries(CAT_KEYS.map((k) => [k, { label: catLabel(k), color: CAT_COLOR[k] }])),
    unsplit: { label: "Not split", color: UNSPLIT },
  };
  const series = [...keys, ...(anyUnsplit ? ["unsplit" as const] : [])];
  const groups = steps.filter((s) => s.marks.length);
  const step = (i: number | null) => (i == null ? null : (steps[i - 1] ?? null));
  const pickX = (s: unknown) => {
    const x = (s as { activeLabel?: number | string } | null)?.activeLabel;
    if (x != null) onSel(sel === Number(x) ? null : Number(x));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!n) return;
    const cur = sel ?? n;
    const to =
      e.key === "ArrowLeft"
        ? Math.max(1, cur - (sel == null ? 0 : 1))
        : e.key === "ArrowRight"
          ? Math.min(n, cur + (sel == null ? 0 : 1))
          : e.key === "Home"
            ? 1
            : e.key === "End"
              ? n
              : null;
    if (to != null) {
      e.preventDefault();
      onSel(to);
    } else if (e.key === "Escape" && sel != null) {
      e.stopPropagation();
      onSel(null);
    } else if (e.key === "Enter" && sel == null) onSel(n);
  };
  const tickFmt = (v: number) => fmtTokens(v);
  const every = Math.max(1, Math.ceil(n / 8));
  const ticks = Array.from({ length: n }, (_, i) => i + 1).filter((i) => i === 1 || i === n || (i % every === 0 && n - i >= every / 2));
  const xAxis = (
    <XAxis
      dataKey="x"
      type="number"
      domain={[0.5, n + 0.5]}
      ticks={ticks}
      allowDecimals={false}
      tickLine={false}
      axisLine={false}
      tickMargin={6}
    />
  );
  const tip = (active: boolean | undefined, payload: unknown) => {
    const d = (payload as readonly { payload?: { x: number } }[] | undefined)?.[0]?.payload;
    const s = d ? step(d.x) : null;
    if (!active || !s) return null;
    const c = mode === "total" ? s.cats : s.delta;
    return (
      <TipCard
        title={
          <>
            {by === "turn" ? "Turn" : "Step"} {s.i}
            {s.gate ? ` · ${s.last.role} (gate)` : ""} <span className="font-normal text-muted-foreground">{time(s.first.at)}</span>
          </>
        }
        rows={[
          ...(c
            ? [...keys]
                .reverse()
                .filter((k) => c[k] > 0)
                .map((k) => ({
                  name: catLabel(k),
                  value: `${mode === "delta" ? "+" : "≈"}${fmtTokens(c[k])}`,
                  color: CAT_COLOR[k],
                  muted: hover != null && hover !== k,
                }))
            : [{ name: "not split", value: fmtTokens(mode === "total" ? s.context : s.deltaContext), color: UNSPLIT }]),
          { name: mode === "total" ? "window (exact)" : "window", value: fmtExact(s.context), muted: true },
          ...(s.ms ? [{ name: "took", value: fmtMs(s.ms), muted: true }] : []),
          ...(s.tools ? [{ name: s.tools === 1 ? "tool call" : "tool calls", value: String(s.tools), muted: true }] : []),
        ]}
        foot={<>{s.marks.length ? `${s.marks.map((m) => m.label).join(" · ")} · ` : ""}click for detail</>}
      />
    );
  };
  return (
    <Card className="min-w-0">
      <Head
        title={
          <>
            Context timeline <Approx />
          </>
        }
        sub={
          <>
            {mode === "total" ? "What each request's window held, by category" : "What each request added, by category"},{" "}
            {by === "turn" ? "one point per turn (a turn ends when the agent answers without a tool)" : "one point per request"}
            {thread === "worker" ? (run.ticket ? " of the worker's own thread" : " of the session's main thread") : ", the gate's included"}
            {sub ? `; ${plural(sub, "subagent request")} not drawn` : ""}. Click a point, or focus the chart and use ← →, for that request.
          </>
        }
      >
        {gate ? (
          <Seg
            label="Which requests"
            value={thread}
            onChange={setThread}
            size="xs"
            options={[
              { id: "worker", label: "Worker" },
              { id: "all", label: "+ gate" },
            ]}
          />
        ) : null}
        <Seg
          label="Granularity"
          value={by}
          onChange={setBy}
          size="xs"
          options={[
            { id: "step", label: "Step" },
            { id: "turn", label: "Turn" },
          ]}
        />
        <Seg
          label="Show"
          value={mode}
          onChange={setMode}
          size="xs"
          options={[
            { id: "total", label: "Total", hint: "Each window, whole" },
            { id: "delta", label: "Delta", hint: "What each one added" },
          ]}
        />
      </Head>
      <CardContent>
        {!n ? (
          <Quiet>No requests in this run.</Quiet>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: a focusable chart that arrow keys drive, not a set of form controls, so not a fieldset
          <div
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is one focus stop that its arrow, Home, End and Escape keys drive (onKey)
            tabIndex={0}
            role="group"
            aria-label={`Context timeline, ${n} ${by}s. Arrow keys move between them; Escape closes the detail.`}
            onKeyDown={onKey}
            className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {/* markers: small badges above the plot, a dashed guide down through both charts; badges that would collide
                fold into one "+N" badge that opens their list */}
            <MarkerBand groups={groups} n={n} by={by} sel={sel} onSel={onSel} mark={mark} setMark={setMark} />
            <ChartContainer config={config} className="h-56 cursor-pointer">
              <ComposedChart data={data} margin={M} syncId="run-timeline" onClick={pickX}>
                <CartesianGrid vertical={false} />
                {xAxis}
                <YAxis tickLine={false} axisLine={false} width={Y_W} tickFormatter={tickFmt} />
                <Tooltip
                  cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => tip(active, payload)}
                />
                {mode === "total" && run.window ? (
                  <ReferenceLine y={run.window} stroke="var(--muted-foreground)" strokeDasharray="2 4" ifOverflow="hidden" />
                ) : null}
                {mode === "total" && run.compactAt ? (
                  <ReferenceArea
                    y1={run.compactAt}
                    y2={run.window ?? undefined}
                    ifOverflow="hidden"
                    fill="var(--muted-foreground)"
                    fillOpacity={0.06}
                  />
                ) : null}
                {series.map((k, i) =>
                  mode === "total" ? (
                    <Area
                      key={k}
                      dataKey={k}
                      stackId="c"
                      type="linear"
                      stroke={`var(--color-${k})`}
                      strokeWidth={1}
                      fill={`var(--color-${k})`}
                      fillOpacity={hover && hover !== k ? 0.12 : 0.85}
                      strokeOpacity={hover && hover !== k ? 0.2 : 1}
                      isAnimationActive
                      animationDuration={350}
                      activeDot={false}
                      onMouseEnter={() => onHover(k)}
                      onMouseLeave={() => onHover(null)}
                      className="transition-[fill-opacity] duration-200"
                    />
                  ) : (
                    <Bar
                      key={k}
                      dataKey={k}
                      stackId="c"
                      fill={`var(--color-${k})`}
                      fillOpacity={hover && hover !== k ? 0.15 : 1}
                      maxBarSize={16}
                      radius={i === series.length - 1 ? [3, 3, 0, 0] : 0}
                      isAnimationActive
                      animationDuration={350}
                      onMouseEnter={() => onHover(k)}
                      onMouseLeave={() => onHover(null)}
                    />
                  ),
                )}
                {groups.map((s) => (
                  <ReferenceLine
                    key={`m${s.i}`}
                    x={s.i}
                    stroke={MARK[(s.marks[0] as Marker).kind].color}
                    strokeDasharray="3 3"
                    strokeOpacity={mark === `${s.i}` ? 1 : 0.55}
                    ifOverflow="extendDomain"
                  />
                ))}
                {sel != null ? <ReferenceLine x={sel} stroke="var(--foreground)" strokeWidth={1.5} /> : null}
              </ComposedChart>
            </ChartContainer>
            {/* the lane: a second measure on its own axis, aligned step for step under the area (never a second scale on one chart) */}
            <div className="mt-1 flex items-center gap-2 pl-1">
              <Seg
                label="Lane"
                value={lane}
                onChange={setLane}
                size="xs"
                options={(Object.keys(LANE_LABEL) as Lane[]).map((l) => ({ id: l, label: LANE_LABEL[l] }))}
              />
              <span className="text-[0.65rem] text-muted-foreground">
                {lane === "duration"
                  ? "time to first token, then generating"
                  : lane === "throughput"
                    ? "output tokens per second of generating (≤ 1000/s)"
                    : "share of the window read from the cache"}
              </span>
            </div>
            <ChartContainer
              config={{
                ttft: { label: "To first token", color: TIME2_COLOR.ttft },
                gen: { label: "Generating", color: TIME2_COLOR.answers },
                tps: { label: "Tokens/s", color: chart(1) },
                cache: { label: "Cache", color: chart(1) },
              }}
              className="h-20 cursor-pointer"
            >
              <ComposedChart data={data} margin={M} syncId="run-timeline" onClick={pickX}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="x" type="number" domain={[0.5, n + 0.5]} hide />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={Y_W}
                  tickCount={3}
                  domain={lane === "cache" ? [0, 1] : [0, "auto"]}
                  tickFormatter={(v: number) => (lane === "duration" ? fmtMs(v) : lane === "cache" ? pct(v) : `${Math.round(v)}`)}
                />
                <Tooltip
                  cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    const d = (payload as readonly { payload?: { x: number } }[] | undefined)?.[0]?.payload;
                    const s = d ? step(d.x) : null;
                    if (!active || !s) return null;
                    return (
                      <TipCard
                        title={`${by === "turn" ? "Turn" : "Step"} ${s.i}`}
                        rows={
                          lane === "duration"
                            ? [
                                { name: "to first token", value: fmtMs(s.ttft), color: TIME2_COLOR.ttft },
                                { name: "generating", value: fmtMs(s.gen), color: TIME2_COLOR.answers },
                              ]
                            : lane === "throughput"
                              ? [{ name: "tokens/s", value: s.tps != null ? `${Math.round(s.tps)}` : "–", color: chart(1) }]
                              : [{ name: "read from cache", value: pct(s.cache, 1), color: chart(1) }]
                        }
                      />
                    );
                  }}
                />
                {lane === "duration" ? (
                  <>
                    <Bar dataKey="ttft" stackId="d" fill="var(--color-ttft)" maxBarSize={12} isAnimationActive={false} />
                    <Bar
                      dataKey="gen"
                      stackId="d"
                      fill="var(--color-gen)"
                      maxBarSize={12}
                      radius={[2, 2, 0, 0]}
                      isAnimationActive={false}
                    />
                  </>
                ) : (
                  <Line
                    dataKey={lane === "cache" ? "cache" : "tps"}
                    stroke={`var(--color-${lane === "cache" ? "cache" : "tps"})`}
                    strokeWidth={2}
                    dot={n < 40 ? { r: 2 } : false}
                    connectNulls
                    isAnimationActive={false}
                  />
                )}
                {groups.map((s) => (
                  <ReferenceLine
                    key={`l${s.i}`}
                    x={s.i}
                    stroke={MARK[(s.marks[0] as Marker).kind].color}
                    strokeDasharray="3 3"
                    strokeOpacity={0.45}
                  />
                ))}
                {sel != null ? <ReferenceLine x={sel} stroke="var(--foreground)" strokeWidth={1.5} /> : null}
              </ComposedChart>
            </ChartContainer>
            <ul className="mt-2 flex flex-wrap gap-x-1 gap-y-0.5 text-xs text-muted-foreground" onMouseLeave={() => onHover(null)}>
              {series.map((k) => (
                <li key={k}>
                  <button
                    type="button"
                    title={k === "unsplit" ? "Requests recorded before the ledger split by category" : CAT_HINT[k as CatKey]}
                    onMouseEnter={() => onHover(k)}
                    onFocus={() => onHover(k)}
                    onBlur={() => onHover(null)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-opacity duration-200 hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                      hover && hover !== k && "opacity-45",
                    )}
                  >
                    <span className="size-2.5 rounded-full" style={{ background: k === "unsplit" ? UNSPLIT : CAT_COLOR[k as CatKey] }} />
                    {k === "unsplit" ? "Not split" : catLabel(k as CatKey)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Reveal open={sel != null}>
          {sel != null && step(sel) ? (
            <RequestDetail
              run={run}
              s={step(sel) as Step}
              prev={step(sel - 1)}
              by={by}
              n={n}
              onSel={onSel}
              hover={hover}
              onHover={onHover}
            />
          ) : null}
        </Reveal>
      </CardContent>
    </Card>
  );
}

const BADGE =
  "flex h-[18px] items-center gap-1 rounded-full border bg-card px-1.5 font-mono text-[0.6rem] leading-none whitespace-nowrap text-foreground shadow-xs transition-transform duration-150 hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";
/** A badge's width at the band's font: the dot, the label, its count, the padding. */
const badgeW = (s: Step) => 26 + MARK[(s.marks[0] as Marker).kind].short.length * 6 + (s.marks.length > 1 ? 16 : 0);

/** The markers above the timeline, placed over their steps. Neighbours that would overlap at this width fold into one
 *  "+N" badge; it opens their list (Escape closes it), each entry opening its step. */
function MarkerBand({
  groups,
  n,
  by,
  sel,
  onSel,
  mark,
  setMark,
}: {
  groups: Step[];
  n: number;
  by: "step" | "turn";
  sel: number | null;
  onSel: (i: number | null) => void;
  mark: string | null;
  setMark: (k: string | null) => void;
}) {
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const ro = useRef<ResizeObserver | null>(null);
  const measure = (el: HTMLFieldSetElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    setWidth(el.clientWidth);
    ro.current = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.current.observe(el);
  };
  const px = (i: number) => Y_W + (width - Y_W - M.right) * ((i - 0.5) / Math.max(1, n));
  // Left to right: a badge joins the cluster before it when it would touch the last one in it.
  const clusters: { steps: Step[]; x: number; w: number }[] = [];
  for (const s of groups) {
    const w = badgeW(s);
    const last = clusters.at(-1);
    if (last && px(s.i) - w / 2 < last.x + last.w / 2 + 4) {
      last.steps.push(s);
      last.x = (px((last.steps[0] as Step).i) + px(s.i)) / 2;
      last.w = 40;
    } else clusters.push({ steps: [s], x: px(s.i), w });
  }
  const clamp = (x: number, w: number) => Math.min(Math.max(x, w / 2), Math.max(w / 2, width - w / 2));
  return (
    <fieldset
      ref={measure}
      className="relative h-5 min-w-auto"
      aria-label="Markers"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open != null) {
          e.stopPropagation();
          setOpen(null);
        }
      }}
    >
      {width
        ? clusters.map((c, ci) => {
            if (c.steps.length === 1) {
              const s = c.steps[0] as Step;
              const lead = s.marks[0] as Marker;
              const k = `${s.i}`;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onSel(s.i)}
                  onMouseEnter={() => setMark(k)}
                  onMouseLeave={() => setMark(null)}
                  onFocus={() => setMark(k)}
                  onBlur={() => setMark(null)}
                  title={s.marks.map((m) => m.label).join(" · ")}
                  aria-label={`${by} ${s.i}: ${s.marks.map((m) => m.label).join(", ")}`}
                  className={cn(
                    BADGE,
                    "absolute top-0 -translate-x-1/2 hover:z-10 focus-visible:z-10",
                    (sel === s.i || mark === k) && "z-10 border-ring",
                  )}
                  style={{ left: clamp(c.x, c.w) }}
                >
                  <span className="size-1.5 rounded-full" style={{ background: MARK[lead.kind].color }} />
                  {MARK[lead.kind].short}
                  {s.marks.length > 1 ? <span className="text-muted-foreground">+{s.marks.length - 1}</span> : null}
                </button>
              );
            }
            const all = c.steps.flatMap((s) => s.marks.map((m) => ({ s, m })));
            const on = open === ci;
            const left = clamp(c.x, c.w);
            return (
              <Fragment key={`c${(c.steps[0] as Step).i}`}>
                <button
                  type="button"
                  aria-expanded={on}
                  style={{ left }}
                  aria-label={`${all.length} markers: ${all.map(({ m }) => m.label).join(", ")}`}
                  title={all.map(({ s, m }) => `${s.i}: ${m.label}`).join(" · ")}
                  onClick={() => setOpen(on ? null : ci)}
                  className={cn(BADGE, "absolute top-0 z-20 -translate-x-1/2", on && "border-ring")}
                >
                  <span className="flex -space-x-0.5">
                    {[...new Set(all.map(({ m }) => m.kind))].slice(0, 3).map((k) => (
                      <span key={k} className="size-1.5 rounded-full ring-1 ring-card" style={{ background: MARK[k].color }} />
                    ))}
                  </span>
                  +{all.length}
                </button>
                {on ? (
                  <ul
                    className="absolute top-full z-30 mt-1 w-56 rounded-md border bg-popover p-1 text-xs text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95"
                    style={{ left: Math.max(0, Math.min(left - 112, width - 224)) }}
                  >
                    {all.map(({ s, m }) => (
                      <li key={`${s.i}${m.kind}${m.at}`}>
                        <button
                          type="button"
                          onClick={() => {
                            onSel(s.i);
                            setOpen(null);
                          }}
                          onMouseEnter={() => setMark(`${s.i}`)}
                          onMouseLeave={() => setMark(null)}
                          className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                        >
                          <span className="size-1.5 shrink-0 rounded-full" style={{ background: MARK[m.kind].color }} />
                          <span className="font-mono text-muted-foreground">
                            {by === "turn" ? "turn" : "step"} {s.i}
                          </span>
                          <span className="min-w-0 flex-1 truncate" title={m.label}>
                            {m.label}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Fragment>
            );
          })
        : null}
    </fieldset>
  );
}

/** One step opened: what its window held (and what it added), how long it took, its tool calls, what happened there. */
function RequestDetail({
  run,
  s,
  prev,
  by,
  n,
  onSel,
  hover,
  onHover,
}: {
  run: RunDetail;
  s: Step;
  prev: Step | null;
  by: "step" | "turn";
  n: number;
  onSel: (i: number | null) => void;
  hover: string | null;
  onHover: (k: string | null) => void;
}) {
  const tools: RunTool[] = run.tools.filter((t) => !t.sub && s.reqs.some((r) => r.session === t.session && r.seq === t.seq));
  const out = s.reqs.reduce(
    (a, r) => ({
      reasoning: a.reasoning + (r.out?.reasoning ?? 0),
      answers: a.answers + (r.out?.answers ?? 0),
      calls: a.calls + (r.out?.calls ?? 0),
    }),
    { reasoning: 0, answers: 0, calls: 0 },
  );
  const cats = s.cats;
  const nav = (
    <span className="flex items-center gap-0.5">
      <button
        type="button"
        disabled={s.i <= 1}
        onClick={() => onSel(s.i - 1)}
        aria-label="Previous"
        className="rounded-sm p-1 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-30 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ChevronLeftIcon className="size-3.5" />
      </button>
      <button
        type="button"
        disabled={s.i >= n}
        onClick={() => onSel(s.i + 1)}
        aria-label="Next"
        className="rounded-sm p-1 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-30 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ChevronRightIcon className="size-3.5" />
      </button>
    </span>
  );
  return (
    <Panel
      onClose={() => onSel(null)}
      title={
        <span className="flex items-center gap-2">
          {by === "turn" ? "Turn" : "Step"} {s.i}{" "}
          <span className="font-normal text-muted-foreground">
            of {n} · {time(s.first.at)}
            {s.reqs.length > 1 ? ` · ${s.reqs.length} requests` : ""}
            {s.gate ? ` · ${s.last.role} (gate)` : ""}
          </span>
          {nav}
        </span>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <div className="plot-label text-muted-foreground">
            Window{" "}
            <span className="normal-case">
              {fmtExact(s.context)} tokens{prev ? ` (${s.context >= prev.context ? "+" : ""}${fmtTokens(s.context - prev.context)})` : ""}
            </span>
          </div>
          <SegBar
            className="mt-1.5"
            tall
            of={s.context}
            hover={hover}
            onHover={onHover}
            parts={
              cats
                ? CAT_KEYS.map((k) => ({
                    key: k,
                    value: cats[k],
                    color: CAT_COLOR[k],
                    label: catLabel(k),
                    detail: s.delta?.[k] ? (
                      <>
                        +{fmtTokens(s.delta[k])} this {by}
                      </>
                    ) : undefined,
                  }))
                : [{ key: "unsplit", value: s.context, color: UNSPLIT, label: "Not split" }]
            }
          />
          {cats ? (
            <ul className="mt-2 grid grid-cols-1 gap-x-4 text-[0.7rem] xl:grid-cols-2" onMouseLeave={() => onHover(null)}>
              {CAT_KEYS.filter((k) => cats[k] > 0).map((k) => (
                <li
                  key={k}
                  className={cn("flex items-center gap-1.5 transition-opacity", hover && hover !== k && "opacity-45")}
                  onMouseEnter={() => onHover(k)}
                >
                  <span className="size-2 shrink-0 rounded-full" style={{ background: CAT_COLOR[k] }} />
                  <span className="min-w-0 flex-1 truncate">{catLabel(k)}</span>
                  <span className="font-mono text-heading tabular-nums">≈{fmtTokens(cats[k])}</span>
                  <span className="w-11 text-right font-mono text-muted-foreground tabular-nums">
                    {s.delta?.[k] ? `+${fmtTokens(s.delta[k])}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
            <Fact label="To first token" value={s.ttft ? fmtMs(s.ttft) : "–"} />
            <Fact label="Generating" value={fmtMs(s.gen)} sub={s.tps != null ? `${Math.round(s.tps)} tok/s` : undefined} />
            <Fact
              label="Output"
              value={fmtTokens(s.output)}
              sub={
                out.reasoning || out.calls
                  ? `≈ ${[out.reasoning ? `${fmtTokens(out.reasoning)} think` : "", out.calls ? `${fmtTokens(out.calls)} calls` : ""].filter(Boolean).join(" · ")}`
                  : undefined
              }
            />
          </div>
          <div className="mt-1 font-mono text-[0.65rem] text-muted-foreground">
            cache read {fmtTokens(s.last.cacheRead)} · write {fmtTokens(s.last.cacheWrite)} · fresh {fmtTokens(s.last.input)}
          </div>
        </div>
        <div className="min-w-0">
          {s.marks.length ? (
            <>
              <div className="plot-label text-muted-foreground">What happened here</div>
              <ul className="mt-1 mb-3 flex flex-col gap-0.5 text-xs">
                {s.marks.map((m) => (
                  <li key={`${m.kind}${m.at}`} className="flex items-center gap-2">
                    <span className="size-1.5 shrink-0 rounded-full" style={{ background: MARK[m.kind].color }} />
                    <span className="min-w-0 flex-1">{m.label}</span>
                    <span className="font-mono text-[0.65rem] text-muted-foreground">{time(m.at)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="plot-label text-muted-foreground">Tool calls ({tools.length})</div>
          {tools.length ? (
            <ol className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto text-xs">
              {tools.map((t, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a tool call has no id and parallel calls can share a start; the list is a fixed record in call order
                <li key={`${t.at}${i}`} className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 translate-y-[-1px] rounded-full",
                      t.ok === false ? "bg-destructive" : "bg-muted-foreground/50",
                    )}
                    title={t.ok === false ? "failed" : "ok"}
                  />
                  <span className="font-mono text-heading">{t.tool}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                    {t.skill ? `skill ${t.skill}` : (t.program ?? "")}
                  </span>
                  <span className="font-mono text-[0.65rem] text-muted-foreground tabular-nums">≈{fmtTokens(t.tokens)}</span>
                  <span className="w-11 text-right font-mono text-[0.65rem] text-heading tabular-nums">
                    {t.ms != null ? fmtMs(t.ms) : "–"}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">None: the agent answered.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}

const Fact = ({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) => (
  <div className="min-w-0 rounded-md border bg-card px-2 py-1.5">
    <div className="truncate text-[0.65rem] text-muted-foreground">{label}</div>
    <div className="font-mono text-sm text-heading tabular-nums">{value}</div>
    {sub ? <div className="font-mono text-[0.6rem] leading-snug break-words text-muted-foreground">{sub}</div> : null}
  </div>
);

// ------------------------------------------------------------------------------------------------- timing strip
const STRIP_LABEL: Record<StripPart["kind"], string> = {
  setup: "Setup",
  model: "Model calls",
  tool: "Tool runs",
  gate: "Review gate",
  overhead: "Overhead",
};
export function TimingStrip({ run, onStep, steps }: { run: RunDetail; onStep: (i: number) => void; steps: Step[] }) {
  const [at, setAt] = useState<{ s: StripPart; x: number } | null>(null);
  const [kind, setKind] = useState<StripPart["kind"] | null>(null);
  const start = Math.min(
    run.claimedAt && run.strip.some((s) => s.kind === "setup") ? run.claimedAt : run.started,
    ...run.strip.map((s) => s.start),
  );
  const end = Math.max(run.ended, ...run.strip.map((s) => s.end));
  const span = Math.max(1, end - start);
  // Time in each kind, merging overlaps (parallel tool calls) so nothing counts twice; overhead is the rest.
  const sums = useMemo(() => {
    const out: Record<StripPart["kind"], number> = { setup: 0, model: 0, tool: 0, gate: 0, overhead: 0 };
    let covered = 0;
    let reach = start;
    for (const s of [...run.strip].sort((a, b) => a.start - b.start)) {
      out[s.kind] += s.end - s.start;
      const from = Math.max(reach, s.start);
      if (s.end > from) {
        covered += s.end - from;
        reach = s.end;
      }
    }
    out.overhead = Math.max(0, span - covered);
    return out;
  }, [run, start, span]);
  const stepAt = (t: number) => steps.find((s) => s.reqs.some((r) => t >= r.at - 500 && t <= r.at + (r.ms ?? 0) + 500))?.i ?? null;
  return (
    <Card className="min-w-0">
      <Head
        title="Timing"
        sub={
          <>
            The run's wall clock, {fmtMs(span)}
            {run.releasedAt ? ` (released ${time(run.releasedAt, false)})` : ""}: model calls on top, tool runs below, the gaps are
            overhead. Point at a call for it; click a model call for its step.
          </>
        }
      />
      <CardContent>
        <div className="relative">
          <div
            className="relative h-9 overflow-hidden rounded-md bg-muted"
            role="img"
            aria-label={(Object.keys(sums) as StripPart["kind"][])
              .filter((k) => sums[k])
              .map((k) => `${STRIP_LABEL[k]} ${fmtMs(sums[k])}`)
              .join(", ")}
            onMouseLeave={() => setAt(null)}
          >
            {run.strip.map((s, i) => (
              // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a segment of one role="img" strip; clicking it is a mouse shortcut to its step, which the context timeline's keys also reach
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: parallel parts can share kind and start; the strip is a fixed record that never reorders
                key={`${s.kind}${s.start}${i}`}
                onMouseEnter={(e) => setAt({ s, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2 })}
                onClick={() => {
                  const i2 = stepAt(s.start);
                  if (i2) onStep(i2);
                }}
                className={cn(
                  "absolute cursor-pointer transition-opacity duration-200",
                  s.kind === "tool"
                    ? "top-[55%] bottom-0"
                    : s.kind === "gate" || s.kind === "setup"
                      ? "inset-y-0 opacity-70"
                      : "top-0 bottom-[45%]",
                  at?.s === s && "brightness-125",
                  kind && kind !== s.kind && "opacity-20",
                )}
                style={{
                  left: `${((s.start - start) / span) * 100}%`,
                  width: `max(2px, ${((s.end - s.start) / span) * 100}%)`,
                  background: STRIP_COLOR[s.kind],
                }}
              />
            ))}
          </div>
          {at ? (
            <div
              className="pointer-events-none absolute bottom-full z-30 mb-1.5 -translate-x-1/2 rounded-md border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-popover-foreground shadow-lg"
              style={{ left: at.x }}
            >
              <div className="flex items-center gap-2">
                <span className="h-0.5 w-3 rounded-full" style={{ background: STRIP_COLOR[at.s.kind] }} />
                <span className="font-mono font-medium text-heading tabular-nums">{fmtMs(at.s.end - at.s.start)}</span>
                <span className="text-muted-foreground">{at.s.label}</span>
              </div>
              <div className="mt-0.5 font-mono text-[0.65rem] text-muted-foreground">
                {time(at.s.start)} → {time(at.s.end)}
              </div>
            </div>
          ) : null}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[0.65rem] text-muted-foreground">
          <span>{time(start, false)}</span>
          <span>{time(end, false)}</span>
        </div>
        <ul className="mt-3 flex flex-wrap gap-x-1 gap-y-0.5 text-xs" onMouseLeave={() => setKind(null)}>
          {(Object.keys(sums) as StripPart["kind"][])
            .filter((k) => sums[k] > 0)
            .map((k) => (
              <li key={k}>
                <button
                  type="button"
                  onMouseEnter={() => setKind(k)}
                  onFocus={() => setKind(k)}
                  onBlur={() => setKind(null)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-muted-foreground transition-opacity hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                    kind && kind !== k && "opacity-45",
                  )}
                >
                  <span
                    className={cn("size-2.5 rounded-full", k === "overhead" && "border bg-muted")}
                    style={k === "overhead" ? undefined : { background: STRIP_COLOR[k] }}
                  />
                  {STRIP_LABEL[k]} <span className="font-mono text-heading tabular-nums">{fmtMs(sums[k])}</span>
                  <span className="font-mono tabular-nums">{pct(sums[k] / span)}</span>
                </button>
              </li>
            ))}
        </ul>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------- the run
/** One run's cards: its token and timing stats, current context, timeline (with the request detail) and wall clock. */
export function RunCards({ d, busy, onPick }: { d: Insights; busy: boolean; onPick?: Pick }) {
  const run = d.run as RunDetail;
  const [hover, setHover] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [by, setBy] = useState<"step" | "turn">("step");
  const [thread, setThread] = useState<"worker" | "all">("worker");
  const steps = useMemo(() => stepsOf(run, thread, by), [run, thread, by]);
  const tl = useRef<HTMLDivElement>(null);
  const t = d.totals;
  const openStep = (i: number) => {
    setSel(i);
    tl.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  const name = run.ticket ? `${run.ticket}#${run.epoch}` : `Radar · ${run.session?.slice(0, 8) ?? "session"}`;
  return (
    <Fade busy={busy} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span>
          <span className="font-mono text-heading">{name}</span> ·{" "}
          {run.kind === "round" ? "PR round" : run.kind === "lead" ? "Radar's own session" : run.kind}
          {run.role && run.role !== run.kind ? ` · ${run.role}` : ""}
        </span>
        <span className="truncate font-mono text-xs" title={run.config ?? undefined}>
          {run.config}
        </span>
        <span className="ml-auto flex flex-wrap gap-4 font-mono text-xs">
          <span>
            <span className="text-heading">{fmtTokens(t.tokens)}</span> tokens
          </span>
          <span>
            <span className="text-heading">{fmtExact(t.requests)}</span> requests
          </span>
          <span>
            <span className="text-heading">{fmtExact(t.tools)}</span> tool calls
          </span>
          <span>
            <span className="text-heading">{fmtMs(t.activeMs)}</span> active
          </span>
          {t.pricedRuns ? (
            <span>
              <span className="text-heading">${t.costUsd.toFixed(2)}</span>
            </span>
          ) : null}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <CurrentContext run={run} hover={hover} onHover={setHover} onStep={openStep} steps={steps} />
        <TimingStrip run={run} onStep={openStep} steps={steps} />
      </div>
      <div ref={tl} className="scroll-mt-16">
        <ContextTimeline
          run={run}
          steps={steps}
          by={by}
          setBy={(b) => {
            setSel(null);
            setBy(b);
          }}
          thread={thread}
          setThread={(x) => {
            setSel(null);
            setThread(x);
          }}
          hover={hover}
          onHover={setHover}
          sel={sel}
          onSel={setSel}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TokenStats d={d} onPick={onPick} title="This run's tokens" />
        <TimingStats d={d} onPick={onPick} />
      </div>
    </Fade>
  );
}
