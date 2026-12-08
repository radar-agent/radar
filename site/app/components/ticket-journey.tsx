// <TicketJourney />: one task's life, a stage at a time, with the command and the events behind each. It plays once
// when it comes into view (not with reduced motion), and the reader can pause, step or jump to any stage. The stages'
// words are JOURNEY (app/lib/explainers.ts), which the page's Markdown for agents uses too.
import { asMarkdown } from "fumadocs-core/server";
import { Check, ChevronLeft, ChevronRight, GitBranch, Pause, Play, RotateCcw, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { JOURNEY, journeyMarkdown } from "@/lib/explainers";
import { useInView, useReducedMotion, useTicker } from "@/lib/motion";
import { Chip, Command, Frame, IconButton, Label, type Tone } from "./explainer-ui";

const STAGE_MS = 6500;
const BEAT_MS = 700;

/** What each task card shows at each stage. */
const FIRST: [string, Tone][] = [
  ["todo", "muted"],
  ["ready", "primary"],
  ["in progress", "live"],
  ["in progress", "live"],
  ["review", "wait"],
  ["review", "wait"],
  ["review", "wait"],
  ["done", "done"],
];

function TicketJourneyView() {
  const [stage, setStage] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [touched, setTouched] = useState(false);
  const [beat, setBeat] = useState(0);
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const last = JOURNEY.length - 1;

  // Plays once, the first time it's seen, unless the reader asked for less motion or already took the controls.
  useEffect(() => {
    if (inView && !touched && !reduced) {
      setPlaying(true);
      setTouched(true);
    }
  }, [inView, touched, reduced]);
  useEffect(() => {
    if (!inView) setPlaying(false);
  }, [inView]);

  useTicker(playing, STAGE_MS, () => {
    setStage((s) => {
      if (s >= last) {
        setPlaying(false);
        return s;
      }
      return s + 1;
    });
  });

  // Each stage's own scene builds up beat by beat; with reduced motion it's all there at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage starts its scene over
  useEffect(() => setBeat(reduced ? 99 : 0), [stage, reduced]);
  useTicker(!reduced && beat < 8, BEAT_MS, () => setBeat((b) => b + 1));

  const go = (n: number, focus = false) => {
    const to = Math.max(0, Math.min(last, n));
    setTouched(true);
    setPlaying(false);
    setStage(to);
    if (focus) tabs.current[to]?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    const keys: Record<string, number> = { ArrowRight: stage + 1, ArrowLeft: stage - 1, Home: 0, End: last };
    const to = keys[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to, true);
  };
  const toggle = () => {
    setTouched(true);
    if (playing) setPlaying(false);
    else {
      if (stage >= last) setStage(0);
      setPlaying(true);
    }
  };

  const s = JOURNEY[stage] ?? JOURNEY[0];
  if (!s) return null;

  return (
    <Frame
      label="One task, start to finish"
      aside={
        <div className="flex items-center gap-1.5">
          <span className="mr-1 font-mono text-xs text-fd-muted-foreground" aria-live="off">
            {stage + 1} / {JOURNEY.length}
          </span>
          <IconButton label="Previous step" onClick={() => go(stage - 1)} disabled={stage === 0}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton label={playing ? "Pause" : stage >= last ? "Play again" : "Play"} onClick={toggle}>
            {playing ? <Pause className="size-4" /> : stage >= last ? <RotateCcw className="size-4" /> : <Play className="size-4" />}
          </IconButton>
          <IconButton label="Next step" onClick={() => go(stage + 1)} disabled={stage === last}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
      }
    >
      <section ref={ref} aria-label="One task's life in Radar">
        <div role="tablist" aria-label="Steps" className="relative flex gap-1 overflow-x-auto px-3 pt-3 pb-2" onKeyDown={onKey}>
          {JOURNEY.map((j, i) => (
            <button
              key={j.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${i}`}
              aria-selected={i === stage}
              aria-controls={`${id}-panel`}
              tabIndex={i === stage ? 0 : -1}
              onClick={() => go(i)}
              className="group flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-md px-1 py-1.5 focus-visible:outline-2 focus-visible:outline-fd-ring"
            >
              <span className="relative flex w-full items-center">
                <span className={cn("h-0.5 flex-1", i === 0 ? "bg-transparent" : i <= stage ? "bg-fd-primary" : "bg-fd-border")} />
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[0.7rem] transition-colors",
                    i < stage && "border-fd-primary bg-fd-primary/15 text-fd-primary",
                    i === stage && "border-fd-primary bg-fd-primary text-fd-primary-foreground shadow-[0_0_12px] shadow-fd-primary/50",
                    i > stage && "border-fd-border bg-fd-background text-fd-muted-foreground group-hover:border-fd-primary/60",
                  )}
                >
                  {i < stage ? <Check className="size-3.5" /> : i + 1}
                </span>
                <span className={cn("h-0.5 flex-1", i === last ? "bg-transparent" : i < stage ? "bg-fd-primary" : "bg-fd-border")} />
              </span>
              <span
                className={cn(
                  "hidden text-center text-[0.7rem] leading-tight md:block",
                  i === stage ? "font-medium text-fd-foreground" : "text-fd-muted-foreground",
                )}
              >
                {j.title}
              </span>
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${stage}`} className="@container border-t border-fd-border">
          <div className="grid gap-4 p-4 @2xl:grid-cols-[1.2fr_1fr] @2xl:gap-5 @2xl:p-5">
            <div className="min-h-30 min-w-0 @2xl:col-start-2 @2xl:row-start-1" aria-live={playing ? "off" : "polite"}>
              <div className="plot-label text-fd-primary">Step {stage + 1}</div>
              <h3 className="mt-1 font-heading text-xl font-semibold text-fd-foreground">{s.title}</h3>
              <p className="mt-2 text-[0.95rem] leading-relaxed text-fd-muted-foreground">{s.text}</p>
            </div>
            <div className="min-w-0 @2xl:col-start-1 @2xl:row-span-2 @2xl:row-start-1">
              <Board stage={stage} />
              <div className="mt-3 min-h-44 rounded-lg border border-dashed border-fd-border p-3">
                <Scene stage={stage} beat={beat} />
              </div>
            </div>
            <div className="min-w-0 self-end rounded-lg bg-fd-secondary/60 p-3 @2xl:col-start-2 @2xl:row-start-2">
              <Label>Behind it</Label>
              {s.commands.length ? (
                <div className="flex flex-col gap-1.5">
                  {s.commands.map((c) => (
                    <Command key={c}>{c}</Command>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-fd-muted-foreground">No command: Radar does this step itself.</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-fd-muted-foreground">Event log:</span>
                {s.events.map((e) => (
                  <Chip key={e} tone="primary">
                    {e}
                  </Chip>
                ))}
                {s.eventsNote ? <span className="text-xs text-fd-muted-foreground">{s.eventsNote}</span> : null}
              </div>
            </div>
          </div>
        </div>
      </section>
    </Frame>
  );
}

/** The two tasks: the endpoint, and the docs that wait for it. */
function Board({ stage }: { stage: number }) {
  const [state, tone] = FIRST[stage] ?? ["todo", "muted"];
  const unblocked = stage === JOURNEY.length - 1;
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      <Card id="rd-a1b2c3" title="Add a health endpoint" state={state} tone={tone} active={stage >= 2 && stage <= 3} />
      <div className="flex flex-col items-center gap-0.5 text-[0.65rem] text-fd-muted-foreground">
        <span className={cn("font-mono", unblocked && "text-fd-primary")}>blocks</span>
        <span className={cn("h-0.5 w-6 rounded-full transition-colors duration-500", unblocked ? "bg-fd-primary" : "bg-fd-border")} />
      </div>
      <Card
        id="rd-d4e5f6"
        title="Document the endpoint"
        state={unblocked ? "in progress" : "waits"}
        tone={unblocked ? "live" : "muted"}
        active={unblocked}
      />
    </div>
  );
}

function Card({ id, title, state, tone, active }: { id: string; title: string; state: string; tone: Tone; active: boolean }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border bg-fd-background p-2.5 transition-colors duration-500",
        active ? "border-fd-primary/70 shadow-[0_0_16px] shadow-fd-primary/15" : "border-fd-border",
      )}
    >
      <div className="font-mono text-[0.65rem] text-fd-muted-foreground">{id}</div>
      <div className="mt-0.5 line-clamp-2 text-sm font-medium text-fd-foreground" title={title}>
        {title}
      </div>
      <div className="mt-2">
        <Chip tone={tone}>
          {tone === "live" ? <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" /> : null}
          {state}
        </Chip>
      </div>
    </div>
  );
}

/** A line that appears on its beat. */
function Line({ at, beat, children, className }: { at: number; beat: number; children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "transition-all duration-300 motion-reduce:transition-none",
        beat >= at ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-1 opacity-0",
        className,
      )}
      aria-hidden={beat < at}
    >
      {children}
    </div>
  );
}

const ACTIONS: { tool: string; arg: string; ok: boolean; why?: string }[] = [
  { tool: "Read", arg: "src/server.ts", ok: true },
  { tool: "Edit", arg: "src/server.ts", ok: true },
  { tool: "Bash", arg: "npm test", ok: true },
  { tool: "Bash", arg: "git push origin main", ok: false, why: "Radar pushes branches itself on hand-back" },
  { tool: "Bash", arg: 'git commit -m "Add GET /health"', ok: true },
];

function Scene({ stage, beat }: { stage: number; beat: number }) {
  const id = JOURNEY[stage]?.id;
  const row = "flex items-start gap-2 text-sm";
  switch (id) {
    case "ask":
      return (
        <div className="flex flex-col gap-2">
          <Line
            at={0}
            beat={beat}
            className="ml-auto max-w-[85%] rounded-lg rounded-br-sm bg-fd-primary/12 px-3 py-2 text-sm text-fd-foreground"
          >
            Add a health endpoint to my-app, and document it.
          </Line>
          <Line at={2} beat={beat} className="max-w-[90%] rounded-lg rounded-bl-sm bg-fd-secondary px-3 py-2 text-sm text-fd-foreground">
            <span className="plot-label mr-1.5 text-fd-primary">Radar</span>
            Filed rd-a1b2c3 for the endpoint and rd-d4e5f6 for its docs. The docs wait for the endpoint.
          </Line>
        </div>
      );
    case "ready":
      return (
        <div className="flex flex-col gap-2">
          <Line at={0} beat={beat} className={row}>
            <Check className="mt-0.5 size-4 shrink-0 text-fd-primary" /> Queued (in todo)
          </Line>
          <Line at={1} beat={beat} className={row}>
            <Check className="mt-0.5 size-4 shrink-0 text-fd-primary" /> Nothing it waits for is still open
          </Line>
          <Line at={2} beat={beat} className={row}>
            <span className="text-fd-muted-foreground">So it's</span> <Chip tone="primary">ready</Chip>
            <span className="text-fd-muted-foreground">and rd-d4e5f6 still waits.</span>
          </Line>
        </div>
      );
    case "start":
      return (
        <div className="flex flex-col gap-3">
          <Line at={0} beat={beat}>
            <Label className="mb-1.5">Working copies of my-app</Label>
            <div className="grid grid-cols-3 gap-1.5">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className={cn(
                    "rounded-md border px-2 py-1.5 font-mono text-[0.68rem] transition-colors duration-500",
                    n === 1 && beat >= 1
                      ? "border-fd-primary bg-fd-primary/10 text-fd-foreground"
                      : "border-fd-border text-fd-muted-foreground",
                  )}
                >
                  slot-{n}
                  <div className="truncate">{n === 1 && beat >= 1 ? "rd-a1b2c3" : "free"}</div>
                </div>
              ))}
            </div>
          </Line>
          <Line at={2} beat={beat} className="text-sm text-fd-muted-foreground">
            Role <span className="font-mono text-fd-foreground">coder</span>, on{" "}
            <span className="font-mono text-fd-foreground">claude/subscription/opus@high</span>
          </Line>
          <Line at={3} beat={beat} className="text-sm text-fd-muted-foreground">
            Branch <span className="font-mono text-fd-foreground">radar/add-health-endpoint</span>
          </Line>
        </div>
      );
    case "work":
      return (
        <div className="flex flex-col gap-1.5 font-mono text-[0.75rem]">
          <Label className="mb-0.5">Each action, checked first</Label>
          {ACTIONS.map((a, i) => (
            <Line key={a.arg} at={i} beat={beat}>
              <div className="flex items-start gap-2">
                {a.ok ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-fd-primary" aria-label="allowed" />
                ) : (
                  <X className="mt-0.5 size-3.5 shrink-0 text-rose-600 dark:text-rose-400" aria-label="refused" />
                )}
                <span className="min-w-0">
                  <span className="text-fd-muted-foreground">{a.tool}</span> <span className="text-fd-foreground">{a.arg}</span>
                  {a.why ? <span className="block text-rose-700 dark:text-rose-300">refused: {a.why}</span> : null}
                </span>
              </div>
            </Line>
          ))}
        </div>
      );
    case "handback":
      return (
        <div className="flex flex-col gap-2.5">
          <Line at={0} beat={beat} className="rounded-md border border-fd-border bg-fd-background p-2.5 text-sm">
            <Label className="mb-1">Handoff</Label>
            Added GET /health. Tests pass. Left: nothing.
          </Line>
          <Line at={2} beat={beat} className="flex items-center gap-2 text-sm text-fd-muted-foreground">
            <span className="font-mono text-fd-foreground">slot-1</span> goes back to the pool <Chip>free</Chip>
          </Line>
        </div>
      );
    case "gate":
      return (
        <div className="flex flex-col gap-2 text-sm">
          <Line at={0} beat={beat} className="flex items-start justify-between gap-2">
            <span>Reviewer 1</span>
            <span className="text-right text-fd-muted-foreground">no problems found</span>
          </Line>
          <Line at={1} beat={beat} className="flex items-start justify-between gap-2">
            <span>Reviewer 2</span>
            <span className="text-right text-fd-muted-foreground">“the handler ignores a database timeout”</span>
          </Line>
          <Line at={3} beat={beat} className="flex items-start justify-between gap-2">
            <span>Verifier</span>
            <span className="text-right text-fd-muted-foreground">checked against the code: not a real problem, kept as advice</span>
          </Line>
          <Line at={5} beat={beat} className="mt-1 flex items-center gap-2">
            <Chip tone="done">gate: pass</Chip>
            <span className="text-xs text-fd-muted-foreground">A real one would go back to the agent as round 2.</span>
          </Line>
        </div>
      );
    case "ship":
      return (
        <ol className="flex flex-col gap-1.5 text-sm">
          {[
            ["Radar pushes the branch and opens pull request #42", "primary"],
            ["A check fails (lint): round 2 fixes it", "deny"],
            ["Checks pass; it's ready for you", "wait"],
            ["You merge it", "wait"],
            ["The build of main is green: the task is done", "done"],
          ].map(([t, tone], i) => (
            <Line key={t} at={i * 1.4} beat={beat}>
              <li className="flex items-center gap-2">
                <GitBranch className={cn("size-3.5 shrink-0", tone === "deny" ? "text-rose-600 dark:text-rose-400" : "text-fd-primary")} />
                <span className={tone === "wait" ? "text-amber-700 dark:text-amber-300" : undefined}>{t}</span>
              </li>
            </Line>
          ))}
        </ol>
      );
    case "next":
      return (
        <div className="flex flex-col gap-2 text-sm">
          <Line at={0} beat={beat} className={row}>
            <Check className="mt-0.5 size-4 shrink-0 text-fd-primary" /> rd-a1b2c3 is done
          </Line>
          <Line at={1} beat={beat} className={row}>
            <Check className="mt-0.5 size-4 shrink-0 text-fd-primary" /> rd-d4e5f6 has nothing left to wait for: ready
          </Line>
          <Line at={2} beat={beat} className={row}>
            <span className="size-2 translate-y-1.5 rounded-full bg-fd-primary motion-safe:animate-pulse" /> The conductor starts it, in a
            working copy of its own
          </Line>
        </div>
      );
    default:
      return null;
  }
}

/** In the page's Markdown for agents (asMarkdown), the same steps as a numbered list. */
export function TicketJourney() {
  return asMarkdown() ? `\n${journeyMarkdown()}\n\n` : <TicketJourneyView />;
}
