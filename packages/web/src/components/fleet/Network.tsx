// The agent network: the person, then Radar (the lead of every stream today), then its workers, grouped by stream when
// it shows more than one. Each worker is a card with its tokens, time, steps and context against its window. Hovering
// a card lights its lane and tickets; clicking opens its worker panel. Radar's card is one quiet line unless something
// waits on you or it's working (what waits on a person first; a healthy state takes no space).
import { CircleUserRoundIcon, RadarIcon } from "lucide-react";
import { useState } from "react";
import { ContextBar, contextSegments } from "@/components/fleet/bits";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";
import { WorkerSidePanel } from "@/components/WorkerPanel";
import { qs, useApi } from "@/lib/api";
import { dayClock, type Fleet, type FleetAgent, fmtDur, fmtPct, pct, pressureVar, RANGES } from "@/lib/fleet";
import { fmtTokens, shortRoute, TONE_LABEL, toneVar } from "@/lib/graph";
import { href } from "@/lib/router";
import { agoText, cn } from "@/lib/utils";
import { AgentEvents } from "./Items";

/** Radar, as the lead: one line (its state and what it handed out), what it's doing when it's working, and what
 *  waits on you when anything does. */
export function CaptainCard({ f, scope }: { f: Fleet; scope?: string }) {
  const r = f.radar;
  const waits = r.waiting.asks + r.waiting.review;
  const counts: [number, string][] = [
    [r.filed, "filed"],
    [r.queued, "queued"],
    [r.answered, "answered"],
    [r.told, "told"],
  ];
  return (
    <div className={cn("rounded-lg border bg-card px-3 py-2", waits && "border-[var(--color-status-waiting)]/60")}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <RadarIcon className="size-3.5" />
        </span>
        <span className="font-heading text-heading">Radar</span>
        <Badge variant="signal">{scope ? `leads ${scope}` : "leads every stream"}</Badge>
        <Tip label={r.lastAt ? `Last acted ${dayClock(r.lastAt)}` : "No action in this window"}>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className={cn("size-1.5 rounded-full", r.state === "working" ? "animate-pulse bg-primary" : "bg-muted-foreground/50")} />
            {r.state === "working" ? "working" : "idle"}
            {r.lastAt ? ` · ${agoText(r.lastAt)}` : ""}
          </span>
        </Tip>
        <span className="ml-auto flex flex-wrap gap-x-2.5 font-mono text-[0.7rem] text-muted-foreground">
          {counts.map(([n, k]) => (
            <span key={k}>
              <span className="text-heading">{n}</span> {k}
            </span>
          ))}
          <span>· {f.range}</span>
        </span>
      </div>
      {r.state === "working" && r.doing ? (
        <div className="mt-1 line-clamp-2 pl-8 text-sm" title={r.doing}>
          {r.doing}
        </div>
      ) : null}
      {waits ? (
        <a href="#/" className="mt-1.5 ml-8 flex items-center gap-2 text-sm text-heading no-underline hover:underline">
          <span className="size-2 rounded-full" style={{ background: toneVar("waiting") }} />
          Waiting on you:{" "}
          {[
            r.waiting.asks ? `${r.waiting.asks} ask${r.waiting.asks > 1 ? "s" : ""}` : "",
            r.waiting.review ? `${r.waiting.review} to review` : "",
          ]
            .filter(Boolean)
            .join(", ")}{" "}
          →
        </a>
      ) : null}
    </div>
  );
}

export function AgentCard({
  a,
  lit,
  dim,
  onHover,
  onOpen,
}: {
  a: FleetAgent;
  lit: boolean;
  dim: boolean;
  onHover: (id: string | null) => void;
  onOpen: (ticket: string) => void;
}) {
  const p = a.context && a.window ? pct(a.context, a.window) : null;
  const remote = a.machine && a.machine !== "local";
  return (
    <button
      type="button"
      onClick={() => onOpen(a.ticket)}
      onMouseEnter={() => onHover(a.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(a.id)}
      onBlur={() => onHover(null)}
      aria-label={`${a.ticket}: ${a.title}, ${a.running ? "running" : TONE_LABEL[a.tone]}. Open its worker.`}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-left transition-[border-color,opacity,box-shadow] duration-150 outline-none hover:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        lit && "border-ring shadow-[0_0_0_1px_var(--ring)]",
        dim && "opacity-40",
      )}
      style={{ borderLeft: `3px solid ${toneVar(a.tone)}` }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={cn("size-2 shrink-0 rounded-full", a.running && "animate-pulse")} style={{ background: toneVar(a.tone) }} />
        <span className="min-w-0 flex-1 truncate text-[0.8rem] text-heading" title={a.title}>
          {a.title}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 font-mono text-[0.65rem] text-muted-foreground">
        <span className="shrink-0">
          {a.ticket} · {a.role}
        </span>
        {a.route ? (
          <span className="min-w-0 truncate rounded border px-1" title={a.route}>
            {shortRoute(a.route)}
          </span>
        ) : null}
        {remote ? (
          <span className="shrink-0 rounded border border-dashed px-1" title={`Runs on the worker machine ${a.machine}`}>
            {a.machine}
          </span>
        ) : null}
        <span className="ml-auto shrink-0">{a.running ? "running" : TONE_LABEL[a.tone].toLowerCase()}</span>
      </div>
      <ContextBar segments={contextSegments(a.context, a.window)} window={a.window} thin />
      <div className="flex items-center gap-2 font-mono text-[0.65rem] text-muted-foreground">
        <Tip
          label={`${a.tokens.toLocaleString()} tokens sent and written in the last ${a.runs > 1 ? `${a.runs} runs` : "run"} in the window${a.live ? ", the running one's live" : ""}`}
        >
          <span>
            <span className="text-heading">{fmtTokens(a.tokens)}</span> tok
          </span>
        </Tip>
        <Tip label="Time its runs took in the window">
          <span>{fmtDur(a.ms)}</span>
        </Tip>
        <Tip label="Model requests (its steps)">
          <span>{a.steps} steps</span>
        </Tip>
        <Tip
          label={
            a.context
              ? `${a.context.toLocaleString()} tokens of context${a.window ? ` of ${a.window.toLocaleString()}` : ""}${a.live ? ", live from its stream" : a.contextAt ? `, at its last request (${dayClock(a.contextAt)})` : ""}`
              : "No request recorded yet"
          }
        >
          <span className="ml-auto" style={{ color: p !== null ? pressureVar(p) : undefined }}>
            {a.context ? (p !== null ? fmtPct(p) : fmtTokens(a.context)) : "—"}
            {a.live ? " live" : ""}
          </span>
        </Tip>
      </div>
    </button>
  );
}

/** The tree, from a fleet already read: you → Radar → each stream's workers. `grouped` heads each stream. */
export function Network({
  f,
  hover,
  onHover,
  onOpen,
  litTickets,
  onlyRunning,
  grouped,
  captain = true,
}: {
  f: Fleet;
  hover: string | null;
  onHover: (id: string | null) => void;
  onOpen: (ticket: string) => void;
  /** Tickets lit from elsewhere (a member's chip, a graph card hovered). */ litTickets?: Set<string> | null;
  onlyRunning: boolean;
  grouped: boolean;
  /** Radar's full card at the root; false: a one-line root, where the page shows the card already (a stream's team). */ captain?: boolean;
}) {
  const byId = new Map(f.agents.map((a) => [a.id, a]));
  const inContext = f.agents.filter((a) => a.running).reduce((n, a) => n + (a.context ?? 0), 0);
  const lit = (a: FleetAgent) => hover === a.id || Boolean(litTickets?.has(a.ticket));
  const anyLit = hover !== null || Boolean(litTickets?.size);
  const groups = f.streams
    .map((s) => ({
      ...s,
      list: s.agents.map((id) => byId.get(id)).filter((a): a is FleetAgent => Boolean(a) && (!onlyRunning || Boolean(a?.running))),
    }))
    .filter((s) => s.list.length);
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-heading">
          <CircleUserRoundIcon className="size-3.5" />
          You
        </span>
        <span>set the goals and limits; Radar answers to you</span>
        <span className="ml-auto font-mono">
          {f.tiles.agents} agents · {f.tiles.running} running · {fmtTokens(inContext)} in context now
        </span>
      </div>
      <div className="ml-3 h-2.5 border-l" />
      {captain ? (
        <CaptainCard f={f} scope={f.stream ?? undefined} />
      ) : (
        <div className="flex items-center gap-2 text-sm">
          <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <RadarIcon className="size-3.5" />
          </span>
          <span className="font-heading text-heading">Radar</span>
          <span className="text-xs text-muted-foreground">
            {f.stream ? `leads ${f.stream === "general" ? "General" : f.stream}` : "leads every stream"}: every worker below reports to it
          </span>
        </div>
      )}
      <div className="ml-3 border-l pt-2.5 pl-4">
        {groups.map((s) => (
          <section key={s.name} className="relative mb-3 last:mb-0">
            <span className="absolute top-2.5 -left-4 w-3 border-t" />
            {grouped ? (
              <div className="mb-1.5 flex items-baseline gap-2">
                <a href={href("streams", s.name)} className="font-mono text-xs text-heading">
                  {s.name === "general" ? "General" : s.name}
                </a>
                <span className="min-w-0 truncate text-xs text-muted-foreground">{s.title}</span>
                <span className="ml-auto shrink-0 font-mono text-[0.65rem] text-muted-foreground">
                  {s.list.filter((a) => a.running).length} running · {s.list.length}
                </span>
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {s.list.map((a) => (
                <AgentCard key={a.id} a={a} lit={lit(a)} dim={anyLit && !lit(a)} onHover={onHover} onOpen={onOpen} />
              ))}
            </div>
          </section>
        ))}
        {!f.agents.length ? <p className="py-1 text-sm text-muted-foreground">No worker ran in the last {f.range}.</p> : null}
        {onlyRunning && f.agents.length && !groups.length ? (
          <p className="py-1 text-sm text-muted-foreground">Nothing running right now.</p>
        ) : null}
        {f.hiddenAgents ? (
          <p className="pt-1 text-xs text-muted-foreground">And {f.hiddenAgents} more, least recent: narrow the window to see them.</p>
        ) : null}
      </div>
    </div>
  );
}

/** All / Running, and the window. */
export function NetworkControls({
  onlyRunning,
  setOnlyRunning,
  range,
  setRange,
}: {
  onlyRunning: boolean;
  setOnlyRunning: (b: boolean) => void;
  range?: string;
  setRange?: (r: string) => void;
}) {
  const seg = (on: boolean) =>
    cn("rounded px-2 py-0.5 text-xs transition-colors", on ? "bg-muted text-heading" : "text-muted-foreground hover:text-heading");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <fieldset className="flex min-w-auto rounded-md border p-0.5" aria-label="Which workers">
        <button type="button" aria-pressed={!onlyRunning} className={seg(!onlyRunning)} onClick={() => setOnlyRunning(false)}>
          All
        </button>
        <button type="button" aria-pressed={onlyRunning} className={seg(onlyRunning)} onClick={() => setOnlyRunning(true)}>
          Running
        </button>
      </fieldset>
      {setRange ? (
        <fieldset className="flex min-w-auto rounded-md border p-0.5" aria-label="Window">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} className={seg(range === r)} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}

/** The network on its own, reading its fleet: one stream (`scope: { stream }`) or every stream grouped (`"all"`).
 *  Clicking a worker opens its panel here unless `onOpen` takes it. */
export function AgentNetwork({
  scope,
  range: initial = "24h",
  onOpen,
}: {
  scope: "all" | { stream: string };
  range?: string;
  onOpen?: (ticket: string) => void;
}) {
  const [range, setRange] = useState(initial);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const q = useApi<Fleet>(`/api/fleet${qs({ stream: scope === "all" ? undefined : scope.stream, range })}`);
  if (!q.data) return q.isError ? <p className="text-sm text-destructive">{(q.error as Error).message}</p> : null;
  const f = q.data;
  const openOne = onOpen ?? setOpen;
  const opened = f.agents.find((a) => a.ticket === open);
  return (
    <div className="flex flex-col gap-2">
      <NetworkControls onlyRunning={onlyRunning} setOnlyRunning={setOnlyRunning} range={range} setRange={setRange} />
      <Network f={f} hover={hover} onHover={setHover} onOpen={openOne} onlyRunning={onlyRunning} grouped={scope === "all"} />
      {onOpen ? null : (
        <WorkerSidePanel ticket={open} onClose={() => setOpen(null)}>
          {opened ? <AgentEvents f={f} ticket={opened.ticket} /> : null}
        </WorkerSidePanel>
      )}
    </div>
  );
}
