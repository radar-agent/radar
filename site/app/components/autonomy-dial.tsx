// <AutonomyDial />: pick a workstream's autonomy level (and the ceiling you set) and see, for the moment it runs out
// of work, what Radar does by itself and what waits for you. Levels and wording are LEVELS (app/lib/explainers.ts),
// from src/tasks/autonomy.ts, drive.ts and planpass.ts; the refusals are the CLI's own text.
import { asMarkdown } from "fumadocs-core/server";
import { useId, useState } from "react";
import { cn } from "@/lib/cn";
import { aboveCeiling, autonomyMarkdown, BUILT_LEVEL, DEFAULT_LEVEL, LEVELS, levelText, notBuilt } from "@/lib/explainers";
import { Chip, Command, Frame, Label } from "./explainer-ui";

const W = 220;
const H = 128;
const CX = 110;
const CY = 116;
const R_IN = 58;
const R_OUT = 86;
const R_LABEL = 104;
const SPAN = 180 / LEVELS.length;

const rad = (deg: number) => (deg * Math.PI) / 180;
const at = (r: number, deg: number) => [CX + r * Math.cos(rad(deg)), CY - r * Math.sin(rad(deg))] as const;
/** The angle at the middle of level n's wedge: 0 on the left, 4 on the right. */
const mid = (n: number) => 180 - SPAN * n - SPAN / 2;

function wedge(n: number): string {
  const a1 = 180 - SPAN * n - 1.2;
  const a2 = 180 - SPAN * (n + 1) + 1.2;
  const [x1, y1] = at(R_OUT, a1);
  const [x2, y2] = at(R_OUT, a2);
  const [x3, y3] = at(R_IN, a2);
  const [x4, y4] = at(R_IN, a1);
  return `M${x1} ${y1} A${R_OUT} ${R_OUT} 0 0 1 ${x2} ${y2} L${x3} ${y3} A${R_IN} ${R_IN} 0 0 0 ${x4} ${y4} Z`;
}

function AutonomyDialView({ stream = "catalog", level: initial = DEFAULT_LEVEL }: { stream?: string; level?: number }) {
  const [level, setLevel] = useState(initial);
  const [ceiling, setCeiling] = useState(DEFAULT_LEVEL);
  const id = useId().replace(/[^\w-]/g, "");
  const tooHigh = level > BUILT_LEVEL;
  const effective = tooHigh ? Math.min(BUILT_LEVEL, ceiling) : Math.min(level, ceiling);
  const shown = LEVELS[tooHigh ? level : effective] ?? LEVELS[DEFAULT_LEVEL];
  const applied = LEVELS[effective];
  if (!shown || !applied) return null;
  const needle = at(R_OUT + 4, mid(level));

  return (
    <Frame label="Autonomy: how far a workstream goes on its own">
      <div className="@container p-4 md:p-5">
        <div className="grid gap-5 @xl:grid-cols-[minmax(0,240px)_1fr] @xl:gap-6">
          <div>
            <fieldset>
              <legend className="sr-only">Autonomy level</legend>
              <div className="relative mx-auto aspect-[220/128] w-full max-w-[280px]">
                <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 size-full" aria-hidden="true">
                  <defs>
                    <pattern id={`${id}-hatch`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="1.4" className="text-fd-border" />
                    </pattern>
                  </defs>
                  {LEVELS.map((l) => (
                    <path
                      key={l.n}
                      d={wedge(l.n)}
                      className={cn(
                        "transition-[fill,opacity] duration-300 motion-reduce:transition-none",
                        l.n <= effective ? "fill-fd-primary" : "fill-fd-muted",
                        l.n === effective && "opacity-100",
                        l.n < effective && "opacity-55",
                        !l.built && "stroke-fd-muted-foreground/50 [stroke-dasharray:3_3]",
                      )}
                      strokeWidth={l.built ? 0 : 1}
                    />
                  ))}
                  {LEVELS.filter((l) => l.n > ceiling).map((l) => (
                    <path key={`over-${l.n}`} d={wedge(l.n)} style={{ fill: `url(#${id}-hatch)` }} />
                  ))}
                  <line
                    x1={CX}
                    y1={CY}
                    x2={needle[0]}
                    y2={needle[1]}
                    className="stroke-fd-foreground transition-all duration-500 motion-reduce:transition-none"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <circle cx={CX} cy={CY} r="6" className="fill-fd-foreground" />
                  <circle cx={CX} cy={CY} r="2.5" className="fill-fd-card" />
                </svg>
                {LEVELS.map((l) => {
                  const [x, y] = at(R_LABEL, mid(l.n));
                  return (
                    <label
                      key={l.n}
                      style={{ left: `${(x / W) * 100}%`, top: `${(y / H) * 100}%` }}
                      className={cn(
                        "absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer flex-col items-center rounded-md px-1.5 py-0.5 text-center leading-tight transition-colors",
                        "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-fd-ring",
                        level === l.n ? "bg-fd-primary/15 text-fd-foreground" : "text-fd-muted-foreground hover:text-fd-foreground",
                      )}
                    >
                      <input
                        type="radio"
                        name={`${id}-level`}
                        value={l.n}
                        checked={level === l.n}
                        onChange={() => setLevel(l.n)}
                        className="sr-only"
                      />
                      <span className="font-mono text-sm font-semibold">{l.n}</span>
                      <span className="text-[0.7rem]">{l.name}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="mt-4">
              <legend className="mb-1.5 text-xs text-fd-muted-foreground">
                Your ceiling <span className="text-fd-muted-foreground/80">(only you set it)</span>
              </legend>
              <div className="flex gap-1">
                {LEVELS.map((l) => (
                  <label
                    key={l.n}
                    className={cn(
                      "flex h-8 flex-1 cursor-pointer items-center justify-center rounded-md border font-mono text-xs transition-colors",
                      "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-fd-ring",
                      ceiling === l.n
                        ? "border-amber-500/70 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "border-fd-border text-fd-muted-foreground hover:text-fd-foreground",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${id}-ceiling`}
                      value={l.n}
                      checked={ceiling === l.n}
                      onChange={() => setCeiling(l.n)}
                      className="sr-only"
                    />
                    <span className="sr-only">Ceiling </span>
                    {l.n}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="min-w-0" aria-live="polite">
            <p className="text-sm text-fd-muted-foreground">
              The <span className="font-mono text-fd-foreground">{stream}</span> workstream has run out of work. What happens next?
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <h3 className="font-heading text-xl font-semibold text-fd-foreground">
                {shown.n} · {shown.name}
              </h3>
              {shown.built ? <Chip tone="primary">built</Chip> : <Chip tone="wait">not built yet</Chip>}
              {shown.n === DEFAULT_LEVEL ? <Chip tone="done">the default</Chip> : null}
            </div>
            <p className="mt-1 text-[0.95rem] text-fd-muted-foreground">{shown.gist}</p>

            {tooHigh || level > ceiling ? (
              <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                <p className="text-fd-foreground">
                  {tooHigh
                    ? "Setting it is refused today:"
                    : `It's above your ceiling, so Radar can't set it. The ${stream} workstream runs at ${levelText(effective)}, and this is what you'd see:`}
                </p>
                <code className="mt-2 block whitespace-pre-wrap break-words font-mono text-[0.75rem] text-amber-800 dark:text-amber-200">
                  {tooHigh ? notBuilt(level) : aboveCeiling(level, ceiling, stream)}
                </code>
              </div>
            ) : null}
          </div>
        </div>
        {applied.built && !tooHigh ? (
          <>
            <div className="mt-5 grid gap-3 @lg:grid-cols-2">
              <Column title="Radar does by itself" items={applied.radar} tone="radar" />
              <Column title="Waits for you" items={applied.you} tone="you" />
            </div>
            {applied.note ? <p className="mt-3 text-sm text-fd-muted-foreground">{applied.note}</p> : null}
            {level <= ceiling ? (
              <div className="mt-4">
                <Command>{`radar stream set ${stream} --autonomy ${applied.name}`}</Command>
                <p className="mt-1.5 text-xs text-fd-muted-foreground">
                  A level you set is pinned: Radar may lower it, not raise it, until you unpin it.
                </p>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Frame>
  );
}

function Column({ title, items, tone }: { title: string; items: string[]; tone: "radar" | "you" }) {
  return (
    <div
      className={cn(
        "rounded-lg border p-3",
        tone === "radar" ? "border-fd-primary/30 bg-fd-primary/5" : "border-amber-500/30 bg-amber-500/5",
      )}
    >
      <Label className={tone === "radar" ? "text-fd-primary" : "text-amber-700 dark:text-amber-300"}>{title}</Label>
      <ul className="flex flex-col gap-1.5 text-sm text-fd-foreground">
        {items.map((t) => (
          <li key={t} className="flex gap-2">
            <span className={cn("mt-2 size-1.5 shrink-0 rounded-full", tone === "radar" ? "bg-fd-primary" : "bg-amber-500")} />
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** In the page's Markdown for agents (asMarkdown), the levels as a table. */
export function AutonomyDial(props: { stream?: string; level?: number }) {
  return asMarkdown() ? `\n${autonomyMarkdown(props.stream)}\n\n` : <AutonomyDialView {...props} />;
}
