// The landing page's "four ideas" section: Organize, Checkpoints, Knowledge and Visibility, each with a small demo
// that moves on its own while it's on screen (not with reduced motion) and that the reader can drive. The examples
// are fictional; what each shows is how Radar behaves (src/tasks, src/services, src/memory, src/usage).
import { Check, Lock } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/cn";
import { useInView, useReducedMotion, useTicker } from "@/lib/motion";

export function FourIdeas() {
  return (
    <section className="not-prose mx-auto w-full max-w-6xl px-6 py-20">
      <p className="plot-label text-fd-primary">Four ideas</p>
      <h2 className="mt-3 max-w-3xl text-3xl font-bold text-fd-foreground md:text-4xl">
        You set the direction. Agents do the work, in plain view.
      </h2>
      <p className="mt-4 max-w-2xl text-fd-muted-foreground">
        Radar is a place to organize what you're working on, and a team of AI agents that moves it forward. You decide where a person has to
        sign off; everywhere else, the agents plan, build, check and follow through, and every step is recorded.
      </p>
      <div className="mt-10 grid gap-4 md:grid-cols-2">
        <Idea
          n={1}
          title="Organize"
          body="Ideas, projects, workstreams and tasks, with what blocks what. When a task is done, the next one starts by itself."
          href="/docs/automation/workstreams"
          more="Workstreams"
        >
          <WorkGraph />
        </Idea>
        <Idea
          n={2}
          title="Checkpoints"
          body="You choose where a person decides: merges, messages others will read, how far each workstream plans for itself. Everything else runs without you."
          href="/docs/automation/autonomy"
          more="Autonomy"
        >
          <Checkpoints />
        </Idea>
        <Idea
          n={3}
          title="Knowledge"
          body="Notes, decisions and rules about your world, each with how Radar knows it and the evidence, so agents act on what's true."
          href="/docs/using-radar/memory"
          more="What Radar remembers"
        >
          <Belief />
        </Idea>
        <Idea
          n={4}
          title="Visibility"
          body="A record of every step, token and message, so nothing happens that you can't look up afterwards."
          href="/docs/using-radar/web-ui"
          more="The web UI"
        >
          <Ledger />
        </Idea>
      </div>
    </section>
  );
}

function Idea({
  n,
  title,
  body,
  href,
  more,
  children,
}: {
  n: number;
  title: string;
  body: string;
  href: string;
  more: string;
  children: ReactNode;
}) {
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-fd-border bg-fd-card">
      <div className="p-5 pb-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-6 items-center justify-center rounded-full bg-fd-primary/15 font-mono text-xs font-bold text-fd-primary">
            {n}
          </span>
          <h3 className="font-heading text-lg font-semibold text-fd-foreground">{title}</h3>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">{body}</p>
      </div>
      <div className="plot-grid flex flex-1 flex-col justify-center border-t border-fd-border bg-fd-background/60 p-4">{children}</div>
      <Link to={href} className="border-t border-fd-border px-5 py-2.5 text-sm text-fd-primary hover:bg-fd-primary/5">
        {more} →
      </Link>
    </article>
  );
}

/** Runs `tick` on a beat while the demo is on screen, unless the reader asked for less motion. */
function useDemo(ms: number, tick: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.5);
  const reduced = useReducedMotion();
  const [held, setHeld] = useState(false);
  useTicker(seen && !reduced && !held, ms, tick);
  return { ref, reduced, hold: () => setHeld(true) };
}

function DemoButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-fd-border bg-fd-card px-2.5 py-1 text-xs text-fd-foreground transition-colors hover:border-fd-primary/60 focus-visible:outline-2 focus-visible:outline-fd-ring"
    >
      {children}
    </button>
  );
}

const TASKS = ["Design the search API", "Build the endpoint", "Write the docs"];

function WorkGraph() {
  // Step 2k: task k is running; step 2k+1: task k is done and the next is ready. Step 6: all done.
  const [step, setStep] = useState(0);
  const next = () => setStep((s) => (s >= 6 ? 0 : s + 1));
  const { ref, hold } = useDemo(1600, next);
  const state = (i: number) => (step > 2 * i ? "done" : step === 2 * i ? "running" : step === 2 * i - 1 ? "ready" : "waits");
  const running = TASKS.findIndex((_, i) => state(i) === "running");
  return (
    <div ref={ref}>
      <div className="mb-3 flex items-center justify-between">
        <span className="font-mono text-[0.7rem] text-fd-muted-foreground">workstream: search</span>
        <DemoButton
          onClick={() => {
            hold();
            next();
          }}
        >
          {step >= 6 ? "Start over" : running >= 0 ? "Finish the running task" : "Let the conductor start it"}
        </DemoButton>
      </div>
      <ol className="flex flex-col gap-1.5 sm:flex-row sm:items-stretch sm:gap-0" aria-live="polite">
        {TASKS.map((t, i) => {
          const s = state(i);
          return (
            <li key={t} className="flex items-center sm:flex-1">
              {i > 0 ? (
                <span
                  className={cn(
                    "hidden h-0.5 w-4 shrink-0 transition-colors duration-500 sm:block",
                    step >= 2 * i - 1 ? "bg-fd-primary" : "bg-fd-border",
                  )}
                />
              ) : null}
              <div
                className={cn(
                  "w-full rounded-lg border px-2.5 py-2 transition-colors duration-500",
                  s === "running" && "border-fd-primary bg-fd-primary/10",
                  s === "ready" && "border-fd-primary/60 border-dashed",
                  s === "done" && "border-fd-border bg-fd-muted/60",
                  s === "waits" && "border-fd-border",
                )}
              >
                <div
                  className={cn("text-[0.8rem] font-medium", s === "done" ? "text-fd-muted-foreground line-through" : "text-fd-foreground")}
                >
                  {t}
                </div>
                <div className="mt-1 flex items-center gap-1 font-mono text-[0.65rem]">
                  {s === "running" ? <span className="size-1.5 rounded-full bg-fd-primary motion-safe:animate-pulse" /> : null}
                  {s === "done" ? <Check className="size-3 text-fd-primary" /> : null}
                  <span className={s === "running" || s === "ready" ? "text-fd-primary" : "text-fd-muted-foreground"}>{s}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Checkpoints() {
  const [slackAsk, setSlackAsk] = useState(true);
  const [batchAsk, setBatchAsk] = useState(false);
  return (
    <ul className="flex flex-col gap-1.5 text-[0.8rem]">
      <Row what="Merge a pull request" fixed="Always you. Radar never merges." />
      <Row what="Reply to a customer" fixed="Always you. It appears as you." />
      <Row
        what="Post in a Slack channel"
        ask={slackAsk}
        onFlip={() => setSlackAsk(!slackAsk)}
        result={slackAsk ? "Waits in your inbox: send, edit or drop it." : "Goes out at once, and is recorded."}
      />
      <Row
        what="Queue a workstream's next batch"
        ask={batchAsk}
        onFlip={() => setBatchAsk(!batchAsk)}
        result={batchAsk ? "Each batch starts on your yes (autonomy: ask)." : "A plan pass queues it by itself (autonomy: plan)."}
      />
    </ul>
  );
}

function Row({ what, fixed, ask, onFlip, result }: { what: string; fixed?: string; ask?: boolean; onFlip?: () => void; result?: string }) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-md border border-fd-border bg-fd-card px-2.5 py-1.5">
      <div className="min-w-0">
        <div className="font-medium text-fd-foreground">{what}</div>
        <div className="text-[0.72rem] text-fd-muted-foreground" aria-live="polite">
          {fixed ?? result}
        </div>
      </div>
      {fixed ? (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 font-mono text-[0.65rem] text-amber-700 dark:text-amber-300">
          <Lock className="size-3" /> you
        </span>
      ) : (
        <button
          type="button"
          role="switch"
          aria-checked={ask}
          aria-label={`${what}: ask me first`}
          onClick={onFlip}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring"
        >
          <span className={cn("font-mono text-[0.65rem]", ask ? "text-amber-700 dark:text-amber-300" : "text-fd-primary")}>
            {ask ? "ask me" : "Radar"}
          </span>
          <span
            className={cn(
              "relative h-4.5 w-8 rounded-full border transition-colors",
              ask ? "border-amber-500/70 bg-amber-500/25" : "border-fd-primary bg-fd-primary/25",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-3 rounded-full transition-all motion-reduce:transition-none",
                ask ? "left-0.5 bg-amber-500" : "left-[0.95rem] bg-fd-primary",
              )}
            />
          </span>
        </button>
      )}
    </li>
  );
}

const EVIDENCE: { basis: string; what: string; source: string }[] = [
  { basis: "reported", what: "said in the planning meeting", source: "meeting notes, line 14" },
  { basis: "observed", what: "seen in the code", source: "src/refunds.ts" },
  { basis: "confirmed", what: "you confirmed it", source: "Radar's tab" },
];

function Belief() {
  const [n, setN] = useState(1);
  const add = () => setN((x) => (x >= EVIDENCE.length ? 1 : x + 1));
  const { ref, hold } = useDemo(2200, add);
  const basis = EVIDENCE[n - 1]?.basis ?? "reported";
  return (
    <div ref={ref}>
      <div className="rounded-lg border border-fd-border bg-fd-card p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[0.68rem] text-fd-muted-foreground">note: billing</span>
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 font-mono text-[0.65rem] transition-colors",
              basis === "confirmed" ? "border-fd-primary bg-fd-primary/15 text-fd-primary" : "border-fd-border text-fd-muted-foreground",
            )}
            aria-live="polite"
          >
            {basis}
          </span>
        </div>
        <p className="mt-1.5 text-[0.85rem] font-medium text-fd-foreground">Refunds over $500 need a second approval.</p>
        <ul className="mt-2 flex flex-col gap-1">
          {EVIDENCE.slice(0, n).map((e) => (
            <li key={e.basis} className="flex items-center gap-2 text-[0.72rem]">
              <Check className="size-3 shrink-0 text-fd-primary" />
              <span className="text-fd-foreground">{e.what}</span>
              <span className="truncate font-mono text-fd-muted-foreground">{e.source}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <span className="text-[0.72rem] text-fd-muted-foreground">An agent on a billing task starts with this in its context.</span>
        <DemoButton
          onClick={() => {
            hold();
            add();
          }}
        >
          {n >= EVIDENCE.length ? "Start over" : "Add evidence"}
        </DemoButton>
      </div>
    </div>
  );
}

const LOG: [string, string, string][] = [
  ["07:15:02", "claimed", "rd-a1b2c3 · coder"],
  ["07:15:09", "tool", "Read src/search.ts"],
  ["07:15:40", "tool", "Bash npm test"],
  ["07:16:12", "tool_denied", "Bash git push origin main"],
  ["07:17:05", "handback_pending", "rd-a1b2c3"],
  ["07:18:31", "gate", "pass · 2 reviewers"],
];

function Ledger() {
  const [tick, setTick] = useState(3);
  const { ref, reduced } = useDemo(1300, () => setTick((x) => (x >= 40 ? 3 : x + 1)));
  // With less motion, the whole run at once.
  const i = reduced ? 24 : tick;
  const shown = Math.min(LOG.length, Math.max(1, Math.ceil(i / 4)));
  const tokens = 18_400 + i * 2_315;
  const tools = 4 + Math.floor(i * 0.9);
  const cost = (0.06 + i * 0.011).toFixed(2);
  return (
    <div ref={ref}>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Tokens" value={tokens.toLocaleString("en-US")} />
        <Stat label="Tool calls" value={String(tools)} />
        <Stat label="Cost" value={`$${cost}`} />
      </div>
      <ol className="mt-2.5 flex flex-col gap-0.5 rounded-md border border-fd-border bg-fd-card px-2.5 py-2 font-mono text-[0.68rem]">
        {LOG.slice(0, shown).map(([t, kind, what]) => (
          <li key={t} className="flex gap-2 whitespace-nowrap">
            <span className="text-fd-muted-foreground">{t}</span>
            <span className={kind === "tool_denied" ? "text-rose-700 dark:text-rose-300" : "text-fd-primary"}>{kind}</span>
            <span className="truncate text-fd-foreground">{what}</span>
          </li>
        ))}
      </ol>
      <div className="mt-1.5 text-right font-mono text-[0.62rem] text-fd-muted-foreground">an example run</div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-fd-border bg-fd-card px-2.5 py-1.5">
      <div className="plot-label text-[0.6rem] text-fd-muted-foreground">{label}</div>
      <div className="font-mono text-sm tabular-nums text-fd-foreground">{value}</div>
    </div>
  );
}
