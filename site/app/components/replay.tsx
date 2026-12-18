// <Replay />: one recorded run of a workflow, played back as it happened. The data is site/app/data/replays.json, which
// scripts/docs/replays.ts writes by running a fictional shop's workflow through Radar's own engine, so every step,
// outcome, question and answer here is what the engine recorded. Each step appears as the run reaches it; a question
// for the person pauses the replay, amber, until the reader answers or a few seconds pass. The reader chooses who answers
// the reply's question (two recorded runs, one each way). With reduced motion it shows the finished run.
import { asMarkdown } from "fumadocs-core/server";
import { Bot, Check, Clock, GitFork, Inbox, MessageSquareText, Pause, Play, RotateCcw, SquareTerminal, User } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import data from "@/data/replays.json";
import { cn } from "@/lib/cn";
import { useInView, useReducedMotion } from "@/lib/motion";

type Step = {
  node: string;
  status: string;
  outcome: string | null;
  start: number;
  end: number | null;
  task?: string | null;
  said?: string;
  question?: string;
  options?: string[];
  answer?: string | null;
  by?: string;
};
type Who = "you" | "radar";

const NODES = data.nodes as Record<string, { type: string; title: string; role: string | null; stage: string | null }>;
const RUNS = data.runs as Record<Who, { endedBy: string; steps: Step[] }>;
const START = "09:12";

/** What does a node's step, in the reader's words, and its icon. */
function doer(node: string): { who: string; icon: ReactNode; kind: "agent" | "ask" | "rule" | "command" | "trigger" } {
  const n = NODES[node];
  const t = n?.type ?? "";
  if (t === "core/event") return { who: "a message in Intercom", icon: <Inbox className="size-3.5" />, kind: "trigger" };
  if (t === "core/ask") return { who: "a question", icon: <User className="size-3.5" />, kind: "ask" };
  if (t === "core/switch") return { who: "a rule, no model", icon: <GitFork className="size-3.5" />, kind: "rule" };
  if (t === "core/command") return { who: "one of Radar's commands", icon: <SquareTerminal className="size-3.5" />, kind: "command" };
  const role = n?.role ?? (n?.stage === "build" ? "coder" : "researcher");
  return { who: `an agent: ${role}`, icon: <Bot className="size-3.5" />, kind: "agent" };
}

const clock = (min: number) => {
  const [h, m] = START.split(":").map(Number) as [number, number];
  const t = h * 60 + m + Math.round(min);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

/** The replay's beats, in order: each step starts, then ends. A skipped step is one beat. */
type Beat = { i: number; phase: "start" | "end" | "skip" };
function beatsOf(steps: Step[]): Beat[] {
  const out: (Beat & { t: number; o: number })[] = [];
  steps.forEach((s, i) => {
    if (s.status === "skipped") out.push({ i, phase: "skip", t: s.start, o: 2 });
    else {
      out.push({ i, phase: "start", t: s.start, o: 0 });
      out.push({ i, phase: "end", t: s.end ?? s.start, o: 1 });
    }
  });
  return out.sort((a, b) => a.t - b.t || a.i - b.i || a.o - b.o).map(({ i, phase }) => ({ i, phase }));
}

const BEAT_MS = 1100;
const READ_MS = 2600;
const WAIT_MS = 5200;

function useTyped(text: string, on: boolean, still: boolean): string {
  const [n, setN] = useState(still ? text.length : 0);
  useEffect(() => {
    if (still || !on) {
      setN(still ? text.length : 0);
      return;
    }
    setN(0);
    const id = window.setInterval(() => setN((k) => Math.min(text.length, k + 3)), 16);
    return () => window.clearInterval(id);
  }, [text, on, still]);
  return text.slice(0, n);
}

function Said({ text, live, still }: { text: string; live: boolean; still: boolean }) {
  const shown = useTyped(text, live, still || !live);
  return <p className="mt-1 text-[0.8rem] leading-relaxed text-radar-mist/90">{live ? shown : text}</p>;
}

function Entry({
  s,
  phase,
  current,
  still,
  onAnswer,
}: {
  s: Step;
  phase: "start" | "end" | "skip";
  current: boolean;
  still: boolean;
  onAnswer: () => void;
}) {
  const d = doer(s.node);
  const title = s.question ?? NODES[s.node]?.title ?? s.node;
  const waiting = d.kind === "ask" && phase === "start";
  const yours = d.kind === "ask" && s.by === "you";
  const skipped = phase === "skip";
  return (
    <li className={cn("relative pl-8", skipped && "opacity-45")}>
      <span
        className={cn(
          "absolute top-1 left-0 flex size-5 items-center justify-center rounded-full border",
          skipped
            ? "border-radar-line text-[#5f6b65]"
            : waiting
              ? "border-amber-400 bg-amber-400/15 text-amber-300 shadow-[0_0_14px] shadow-amber-400/50"
              : d.kind === "ask"
                ? yours
                  ? "border-amber-400/70 text-amber-300"
                  : "border-radar-green text-radar-green"
                : phase === "start"
                  ? "border-radar-green bg-radar-green/15 text-radar-glow shadow-[0_0_12px] shadow-radar-green/50"
                  : "border-radar-green/60 text-radar-green",
        )}
      >
        {d.icon}
      </span>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-[#f3f6f4]">{title}</span>
        <span className="font-mono text-[0.7rem] text-[#6b7771]">
          {skipped ? "not needed this time" : `${d.who} · ${clock(phase === "start" ? s.start : (s.end ?? s.start))}`}
        </span>
      </div>
      {skipped ? null : waiting ? (
        <div className="mt-2 rounded-lg border border-amber-400/50 bg-amber-400/10 p-3">
          <p className="text-[0.8rem] text-amber-100">
            <span className="plot-label text-amber-300">{s.by === "you" ? "Waiting for you" : "Radar is answering"}</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(s.options ?? []).map((o) => (
              <button
                key={o}
                type="button"
                disabled={!current || o !== s.answer}
                onClick={onAnswer}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-xs transition-colors",
                  o === s.answer
                    ? "border-amber-300 bg-amber-300 font-semibold text-radar-ink hover:bg-amber-200 disabled:opacity-60"
                    : "border-amber-400/30 text-amber-100/60",
                )}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      ) : phase === "start" ? (
        <p className="mt-1 flex items-center gap-1.5 text-[0.8rem] text-radar-glow/90">
          <Clock className="size-3" /> {s.task ? `on it: ${s.task}` : "working"}
        </p>
      ) : d.kind === "ask" ? (
        <p className="mt-1 text-[0.8rem] text-radar-mist/90">
          <span className={cn("font-semibold", s.by === "you" ? "text-amber-300" : "text-radar-green")}>
            {s.by === "you" ? "You" : "Radar"} answered:
          </span>{" "}
          {s.answer}
        </p>
      ) : d.kind === "rule" ? (
        <p className="mt-1 text-[0.8rem] text-radar-mist/90">
          {s.outcome === "tell" ? "Yes: the customer saw the wrong invoice, so they're told." : "No: corrected quietly."}
        </p>
      ) : s.said ? (
        <Said text={s.said} live={current} still={still} />
      ) : null}
    </li>
  );
}

function ReplayView() {
  const [who, setWho] = useState<Who>("you");
  const run = RUNS[who];
  const beats = useMemo(() => beatsOf(run.steps), [run]);
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.2);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(true);
  const still = reduced;
  const shown = still ? beats.length : at;
  const done = shown >= beats.length;
  const beat = beats[shown - 1];
  const cur = beat ? run.steps[beat.i] : undefined;
  const waitingOnReader = Boolean(beat?.phase === "start" && cur?.question);

  useEffect(() => {
    if (still || !playing || !seen || done) return;
    const ms = waitingOnReader ? (cur?.by === "you" ? WAIT_MS : BEAT_MS) : beat?.phase === "end" && cur?.said ? READ_MS : BEAT_MS;
    const id = window.setTimeout(() => setAt((n) => n + 1), at === 0 ? 400 : ms);
    return () => window.clearTimeout(id);
  }, [still, playing, seen, done, at, waitingOnReader, cur, beat]);

  useEffect(() => {
    if (done && !still && playing) {
      const id = window.setTimeout(() => setAt(0), 9000);
      return () => window.clearTimeout(id);
    }
  }, [done, still, playing]);

  const visible = new Map<number, "start" | "end" | "skip">();
  for (const b of beats.slice(0, shown)) visible.set(b.i, b.phase);
  const order = [...visible.keys()];
  const minutes = cur ? (beat?.phase === "start" ? cur.start : (cur.end ?? cur.start)) : 0;
  const yourMinutes = run.steps.filter((s) => s.by === "you").length;

  return (
    <div
      ref={ref}
      data-capture="replay"
      className="overflow-hidden rounded-xl border border-radar-line bg-radar-ink/95 shadow-2xl shadow-black/50 ring-1 ring-radar-green/10"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-radar-line px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-radar-green/70" />
        <span className="plot-label text-[#8a958f]">workflow · {data.workflow.title}</span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label={playing ? "Pause the replay" : "Play the replay"}
            onClick={() => setPlaying((p) => !p)}
            className="rounded p-1 text-[#8a958f] hover:text-[#f3f6f4]"
          >
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
          <button
            type="button"
            aria-label="Play it again"
            onClick={() => setAt(0)}
            className="rounded p-1 text-[#8a958f] hover:text-[#f3f6f4]"
          >
            <RotateCcw className="size-3.5" />
          </button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-radar-line/70 px-4 py-2 text-xs text-[#8a958f]">
        <MessageSquareText className="size-3.5" />
        Who answers “Send this reply?”
        <fieldset className="ml-1 inline-flex rounded-md border border-radar-line p-0.5">
          <legend className="sr-only">Who answers the reply's question</legend>
          {(["you", "radar"] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={who === w}
              onClick={() => {
                setWho(w);
                setAt(0);
                setPlaying(true);
              }}
              className={cn(
                "rounded px-2 py-0.5 transition-colors",
                who === w ? (w === "you" ? "bg-amber-400/20 text-amber-200" : "bg-radar-green/20 text-radar-glow") : "hover:text-[#f3f6f4]",
              )}
            >
              {w === "you" ? "You" : "Radar"}
            </button>
          ))}
        </fieldset>
      </div>
      <ol
        className="relative min-h-[34rem] space-y-3.5 px-4 py-4 text-sm sm:min-h-[30rem] before:absolute before:top-5 before:bottom-5 before:left-[1.6rem] before:w-px before:bg-radar-line"
        aria-live="polite"
      >
        {order.map((i) => {
          const s = run.steps[i] as Step;
          return (
            <Entry
              key={`${who}-${s.node}`}
              s={s}
              phase={visible.get(i) as "start" | "end" | "skip"}
              current={!still && beat?.i === i}
              still={still}
              onAnswer={() => setAt((n) => n + 1)}
            />
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-radar-line px-4 py-2.5 font-mono text-[0.7rem] text-[#6b7771]">
        <span>{done ? `ended: ${run.endedBy}` : `${clock(minutes)}, ${Math.round(minutes)} min in`}</span>
        <span className="ml-auto">
          {done ? (
            <span className="inline-flex items-center gap-1 text-radar-green">
              <Check className="size-3" /> {yourMinutes} {yourMinutes === 1 ? "question" : "questions"} for you
            </span>
          ) : (
            "a recorded run, fictional shop"
          )}
        </span>
      </div>
    </div>
  );
}

/** The run as Markdown for agents: each step in order. */
export function replayMarkdown(): string {
  const lines = RUNS.you.steps
    .filter((s) => s.status !== "skipped")
    .map((s, i) => {
      const n = NODES[s.node];
      const what = s.question ? `${s.question} Answered: ${s.answer}.` : (s.said ?? s.outcome ?? "");
      return `${i + 1}. **${s.question ? "A question" : (n?.title ?? s.node)}** (${doer(s.node).who}, ${clock(s.end ?? s.start)}): ${what}`;
    });
  return [`**A recorded run of the "${data.workflow.title}" workflow:**`, "", ...lines].join("\n");
}

export function Replay() {
  return asMarkdown() ? `\n${replayMarkdown()}\n\n` : <ReplayView />;
}
