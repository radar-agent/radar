// The collaboration timeline: one lane per agent on a shared time axis, the person's and Radar's on top, then each
// worker's. A worker's runs are thin bars; what happened sits on them as markers (claimed, asked, answered, told,
// handed back, PR rounds, the review gate); arrows run from Radar's lane down to a worker's where Radar filed or queued
// a ticket the worker then claimed. "Sequence" spaces the events evenly in order instead (dsh's idea), for a busy hour.
// Hovering a lane or a marker lights it and dims the rest; a marker opens its event (Enter too; Esc closes).
import {
  ArrowRightLeftIcon,
  CircleDotIcon,
  FilePlusIcon,
  GitPullRequestIcon,
  HandIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  MessageSquareReplyIcon,
  MessageSquareTextIcon,
  PlayIcon,
  ShieldCheckIcon,
  SquareIcon,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  clock,
  dayClock,
  EV_GROUP,
  EV_LABEL,
  EV_VAR,
  type EvKind,
  type Fleet,
  type FleetAgent,
  GROUP_LABEL,
  groupVar,
  type LaneEvent,
} from "@/lib/fleet";
import { shortRoute, toneVar } from "@/lib/graph";
import { cn } from "@/lib/utils";

export const EV_ICON: Record<EvKind, LucideIcon> = {
  filed: FilePlusIcon,
  queued: PlayIcon,
  claimed: CircleDotIcon,
  asked: MessageCircleQuestionIcon,
  answered: MessageSquareReplyIcon,
  told: MessageSquareTextIcon,
  handback: HandIcon,
  round: GitPullRequestIcon,
  gate: ShieldCheckIcon,
  released: SquareIcon,
};

const LANE_H = 38;
const LABEL_W = 220;
const LABEL_W_NARROW = 124;
const PITCH = 26;
const PAD = 14;

type Lane = { id: string; label: string; sub: string; kind: "you" | "radar" | "worker"; agent?: FleetAgent };

export const Lanes = memo(function Lanes({
  f,
  hoverLane,
  onHoverLane,
  onOpenEvent,
  onOpenWorker,
  highlightKinds,
  selectedSeq,
}: {
  f: Fleet;
  hoverLane: string | null;
  onHoverLane: (id: string | null) => void;
  onOpenEvent: (e: LaneEvent) => void /** A worker's lane label: its ticket. */;
  onOpenWorker: (ticket: string) => void;
  /** Kinds a hovered tile counts: their markers light, the rest dim. */
  highlightKinds?: EvKind[] | null;
  selectedSeq?: number | null;
}) {
  const [mode, setMode] = useState<"time" | "sequence">("time");
  const [hoverEv, setHoverEv] = useState<LaneEvent | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", on);
    };
  }, []);

  // Lanes: you (when you did something), Radar, then the workers in the network's order.
  const lanes = useMemo((): Lane[] => {
    const byId = new Map(f.agents.map((a) => [a.id, a]));
    const out: Lane[] = [];
    if (f.events.some((e) => e.lane === "you")) out.push({ id: "you", label: "You", sub: "the person", kind: "you" });
    out.push({ id: "radar", label: "Radar", sub: `captain of ${f.stream ?? "every stream"}`, kind: "radar" });
    for (const s of f.streams)
      for (const id of s.agents) {
        const a = byId.get(id);
        if (a)
          out.push({
            id,
            label: a.title,
            sub: `${a.ticket} · ${a.role}${a.route ? ` · ${shortRoute(a.route)}` : ""}`,
            kind: "worker",
            agent: a,
          });
      }
    return out;
  }, [f]);
  const laneIdx = useMemo(() => new Map(lanes.map((l, i) => [l.id, i])), [lanes]);
  const events = useMemo(() => f.events.filter((e) => laneIdx.has(e.lane)), [f.events, laneIdx]);

  // X: by time across the window, or one step per event in order.
  const labelW = narrow ? LABEL_W_NARROW : LABEL_W;
  const trackW = Math.max(width - labelW, mode === "sequence" ? events.length * PITCH + 2 * PAD : 560);
  const seqX = useMemo(() => new Map(events.map((e, i) => [e.seq, PAD + i * PITCH + PITCH / 2])), [events]);
  const xAt = (at: number, seq?: number) =>
    mode === "sequence" && seq !== undefined
      ? (seqX.get(seq) ?? PAD)
      : PAD + ((at - f.since) / Math.max(1, f.until - f.since)) * (trackW - 2 * PAD);
  const xSpan = (at: number) => {
    if (mode === "time") return xAt(Math.max(f.since, Math.min(at, f.until)));
    // In sequence, a run spans from its first event's step to its last's.
    let best = PAD;
    for (const e of events) if (e.at <= at) best = seqX.get(e.seq) ?? best;
    return best;
  };
  const y = (lane: string) => (laneIdx.get(lane) ?? 0) * LANE_H + LANE_H / 2;
  const H = lanes.length * LANE_H;

  // Time ticks: every 1, 3, 6 or 12 hours, as the window allows.
  const ticks = useMemo(() => {
    if (mode !== "time") return [];
    const span = f.until - f.since;
    const step =
      [3_600_000, 3 * 3_600_000, 6 * 3_600_000, 12 * 3_600_000, 86_400_000].find((s) => span / s <= Math.max(4, trackW / 110)) ??
      86_400_000;
    const out: number[] = [];
    const start = Math.ceil(f.since / step) * step;
    for (let t = start; t <= f.until; t += step) out.push(t);
    return out;
  }, [mode, f.since, f.until, trackW]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mode and f.until are the triggers: the track is redrawn wider, so scroll it to its end again
  useEffect(() => {
    // Latest first in view: scroll the track to its end when it overflows.
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [mode, f.until]);

  const focusLane = hoverEv ? null : hoverLane;
  const touches = (e: { lane: string; to?: string | null }) => !focusLane || e.lane === focusLane || e.to === focusLane;
  const kindLit = (k: EvKind) => !highlightKinds || highlightKinds.includes(k);
  const groups = [...new Set(events.map((e) => EV_GROUP[e.kind]))];

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {events.length} events · {lanes.length} lanes{f.hiddenAgents ? ` (${f.hiddenAgents} quieter workers not drawn)` : ""}
        </span>
        <fieldset className="ml-auto flex min-w-auto rounded-lg border p-0.5" aria-label="Spacing">
          {(["time", "sequence"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn("rounded-md px-2 py-0.5 transition-colors", mode === m && "bg-accent text-heading")}
            >
              {m === "time" ? "Time" : "Sequence"}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="relative flex overflow-hidden rounded-lg border bg-background">
        {/* Lane labels: sticky beside the track. */}
        <div className="shrink-0 border-r bg-card" style={{ width: labelW }}>
          <div className="h-6 border-b" />
          {lanes.map((l) => (
            <button
              key={l.id}
              type="button"
              onMouseEnter={() => onHoverLane(l.id)}
              onMouseLeave={() => onHoverLane(null)}
              onFocus={() => onHoverLane(l.id)}
              onBlur={() => onHoverLane(null)}
              onClick={() => (l.agent ? onOpenWorker(l.agent.ticket) : undefined)}
              className={cn(
                "flex w-full min-w-0 items-center gap-2 border-b px-2 text-left outline-none transition-[background-color,opacity] last:border-b-0 focus-visible:bg-muted",
                hoverLane === l.id && "bg-accent/60",
                hoverLane && hoverLane !== l.id && "opacity-50",
                l.kind !== "worker" && "bg-muted/40",
              )}
              style={{ height: LANE_H }}
              title={`${l.label}\n${l.sub}`}
            >
              {l.kind === "worker" ? (
                <span
                  className={cn("size-2 shrink-0 rounded-full", l.agent?.running && "animate-pulse")}
                  style={{ background: toneVar(l.agent?.tone ?? "queued") }}
                />
              ) : (
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded text-[0.55rem] font-bold",
                    l.kind === "radar" ? "bg-primary text-primary-foreground" : "bg-foreground text-background",
                  )}
                >
                  {l.kind === "radar" ? "R" : "Y"}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate text-xs", l.kind === "worker" ? "text-foreground" : "font-medium text-heading")}>
                  {l.label}
                </span>
                <span className="block truncate font-mono text-[0.6rem] text-muted-foreground">{l.sub}</span>
              </span>
            </button>
          ))}
        </div>
        {/* The track. */}
        <div ref={scroller} className="min-w-0 flex-1 overflow-x-auto">
          <div className="relative" style={{ width: trackW, height: H + 24 }}>
            <div className="sticky top-0 h-6 border-b">
              {ticks.map((t) => (
                <span
                  key={t}
                  className="absolute top-1 -translate-x-1/2 font-mono text-[0.6rem] whitespace-nowrap text-muted-foreground"
                  style={{ left: xAt(t) }}
                >
                  {f.until - f.since > 86_400_000 ? dayClock(t) : clock(t)}
                </span>
              ))}
              {mode === "sequence" ? (
                <span className="absolute top-1 left-2 font-mono text-[0.6rem] text-muted-foreground">
                  earliest → latest, one step per event
                </span>
              ) : null}
            </div>
            <svg className="absolute left-0" style={{ top: 24 }} width={trackW} height={H} aria-hidden>
              <defs>
                <marker id="lane-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill={groupVar("delegation")} />
                </marker>
              </defs>
              {lanes.map((l, i) => (
                <line key={l.id} x1={0} x2={trackW} y1={(i + 1) * LANE_H} y2={(i + 1) * LANE_H} stroke="var(--border)" strokeWidth={1} />
              ))}
              {ticks.map((t) => (
                <line key={t} x1={xAt(t)} x2={xAt(t)} y1={0} y2={H} stroke="var(--border)" strokeDasharray="2 4" strokeWidth={1} />
              ))}
              {/* Runs: a thin bar from claim to release (to now while running). */}
              {f.spans.map((s) =>
                laneIdx.has(s.lane) ? (
                  <rect
                    key={`${s.ticket}-${s.epoch}`}
                    x={xSpan(s.start)}
                    y={y(s.lane) - 2}
                    width={Math.max(3, xSpan(s.end ?? f.until) - xSpan(s.start))}
                    height={4}
                    rx={2}
                    fill={s.end === null ? "var(--color-status-working)" : "var(--muted-foreground)"}
                    opacity={!focusLane || s.lane === focusLane ? (s.end === null ? 0.7 : 0.35) : 0.1}
                    className="transition-opacity"
                  />
                ) : null,
              )}
              {/* Messages: a faint line to whom they went. */}
              {events
                .filter((e) => e.to && laneIdx.has(e.to) && e.kind !== "filed" && e.kind !== "queued")
                .map((e) => (
                  <line
                    key={`m${e.seq}`}
                    x1={xAt(e.at, e.seq)}
                    x2={xAt(e.at, e.seq)}
                    y1={y(e.lane)}
                    y2={y(e.to as string)}
                    stroke={EV_VAR[e.kind]}
                    strokeWidth={1.25}
                    strokeDasharray="3 3"
                    opacity={touches(e) && kindLit(e.kind) ? 0.55 : 0.08}
                    className="transition-opacity"
                  />
                ))}
              {/* Delegations: Radar (or you) filed or queued it, then this worker claimed it. */}
              {f.delegations
                .filter((d) => laneIdx.has(d.from) && laneIdx.has(d.to))
                .map((d) => {
                  const x1 = xAt(d.fromAt, d.fromSeq);
                  const x2 = xAt(d.toAt, d.toSeq);
                  const y1 = y(d.from) + 7;
                  const y2 = y(d.to) - 8;
                  const on = !focusLane || d.to === focusLane || d.from === focusLane;
                  return (
                    <path
                      key={`d${d.toSeq}`}
                      d={`M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`}
                      fill="none"
                      stroke={groupVar("delegation")}
                      strokeWidth={on && focusLane ? 2 : 1.5}
                      markerEnd="url(#lane-arrow)"
                      opacity={on && kindLit(d.kind) ? 0.8 : 0.08}
                      className="transition-opacity"
                    >
                      <title>{`${d.from === "you" ? "You" : "Radar"} ${d.kind} ${d.ticket}; a worker claimed it ${Math.round((d.toAt - d.fromAt) / 60_000)} min later`}</title>
                    </path>
                  );
                })}
            </svg>
            {/* Markers: buttons, so they're reachable by keyboard. */}
            <div className="absolute left-0" style={{ top: 24, width: trackW, height: H }}>
              {events.map((e) => {
                const Icon = EV_ICON[e.kind];
                const lit = touches(e) && kindLit(e.kind);
                return (
                  <button
                    key={e.seq}
                    type="button"
                    onClick={() => onOpenEvent(e)}
                    onMouseEnter={() => setHoverEv(e)}
                    onMouseLeave={() => setHoverEv(null)}
                    onFocus={() => setHoverEv(e)}
                    onBlur={() => setHoverEv(null)}
                    aria-label={`${EV_LABEL[e.kind]}, ${dayClock(e.at)}: ${e.text}`}
                    className={cn(
                      "absolute flex size-[18px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[5px] border-2 border-background outline-none transition-[opacity,transform] hover:scale-125 focus-visible:scale-125 focus-visible:ring-2 focus-visible:ring-ring",
                      selectedSeq === e.seq && "scale-125 ring-2 ring-ring",
                    )}
                    style={{
                      left: xAt(e.at, e.seq),
                      top: y(e.lane),
                      background: EV_VAR[e.kind],
                      opacity: lit ? 1 : 0.15,
                      zIndex: hoverEv?.seq === e.seq ? 3 : 1,
                    }}
                  >
                    <Icon className="size-2.5 text-white" strokeWidth={2.5} />
                  </button>
                );
              })}
              {hoverEv ? (
                <div
                  className="pointer-events-none absolute z-10 w-64 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg"
                  style={{
                    left: Math.min(Math.max(8, xAt(hoverEv.at, hoverEv.seq) - 128), trackW - 264),
                    top: y(hoverEv.lane) + (y(hoverEv.lane) > H / 2 ? -80 : 16),
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="size-2 rounded-sm" style={{ background: EV_VAR[hoverEv.kind] }} />
                    <span className="text-heading">{EV_LABEL[hoverEv.kind]}</span>
                    <span className="ml-auto font-mono text-muted-foreground">{dayClock(hoverEv.at)}</span>
                  </div>
                  <div className="mt-0.5 line-clamp-3">{hoverEv.text}</div>
                  <div className="mt-0.5 text-muted-foreground">Enter or click for more</div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {groups.map((g) => (
          <span key={g} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: groupVar(g) }} />
            {GROUP_LABEL[g]}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="h-1 w-4 rounded-full bg-[var(--color-status-working)] opacity-70" />
          running
        </span>
        <span className="flex items-center gap-1.5">
          <ArrowRightLeftIcon className="size-3" style={{ color: groupVar("delegation") }} />
          Radar delegated, a worker claimed
        </span>
      </div>
    </div>
  );
});
