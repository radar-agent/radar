// <ShadowCompare />: a workflow deciding beside Radar's code before it's trusted to act, and the same decisions replayed
// against another limit. The decisions are site/app/data/replays.json's `shadow`: pull requests' rounds put through the
// loop's own decide() (src/tasks/loop.ts) in a scratch home, compared and recorded by the flows module's shadow, once
// for each version the person saved with a different step-back limit (scripts/docs/replays.ts).
import { asMarkdown } from "fumadocs-core/server";
import { Check, X } from "lucide-react";
import { useState } from "react";
import data from "@/data/replays.json";
import { cn } from "@/lib/cn";

type Decision = { pr: string; round: number; code: string; graph: string | null };
const SHADOW = data.shadow as Record<string, Decision[]>;
const LIMITS = Object.keys(SHADOW)
  .map(Number)
  .sort((a, b) => a - b);
const DEFAULT = 3;

const WORDS: Record<string, string> = {
  round: "another round",
  budget: "step back: too many rounds",
  "check-failing": "step back: a check keeps failing",
  "finding-back": "step back: a problem came back",
};
const say = (c: string | null) => (c ? (WORDS[c] ?? c) : "nothing");

function ShadowView() {
  const [limit, setLimit] = useState(DEFAULT);
  const rows = [...(SHADOW[String(limit)] ?? [])].sort((a, b) => Number(a.code === a.graph) - Number(b.code === b.graph));
  const agree = rows.filter((r) => r.code === r.graph).length;
  return (
    <div data-capture="shadow" className="overflow-hidden rounded-xl border border-fd-border bg-fd-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-fd-border px-4 py-3">
        <label htmlFor="shadow-limit" className="text-sm text-fd-foreground">
          Step back after
        </label>
        <input
          id="shadow-limit"
          type="range"
          min={LIMITS[0]}
          max={LIMITS[LIMITS.length - 1]}
          step={1}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className="w-32 accent-[var(--color-fd-primary)]"
        />
        <span className="font-mono text-sm text-fd-foreground">
          {limit} rounds{limit === DEFAULT ? " (live)" : " (a new version)"}
        </span>
        <span
          className={cn(
            "ml-auto rounded-full px-3 py-1 text-sm font-medium",
            agree === rows.length ? "bg-fd-primary/15 text-fd-primary" : "bg-amber-400/15 text-amber-700 dark:text-amber-300",
          )}
        >
          agreed {agree} of {rows.length}
        </span>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 px-4 pt-3 text-[0.7rem] uppercase tracking-wide text-fd-muted-foreground sm:grid-cols-[1.3fr_1fr_1fr]">
        <span>Pull request, round</span>
        <span>Radar's code chose</span>
        <span>The workflow would</span>
      </div>
      <ul className="max-h-80 overflow-y-auto px-4 pb-3">
        {rows.map((r) => {
          const same = r.code === r.graph;
          return (
            <li
              key={`${r.pr}-${r.round}`}
              className={cn(
                "grid grid-cols-[1fr_auto_auto] items-center gap-x-4 border-b border-fd-border/60 py-1.5 text-sm last:border-0 sm:grid-cols-[1.3fr_1fr_1fr]",
                !same && "bg-amber-400/5",
              )}
            >
              <span className="truncate text-fd-foreground">
                {r.pr} <span className="font-mono text-xs text-fd-muted-foreground">#{r.round}</span>
              </span>
              <span className="text-fd-muted-foreground">{say(r.code)}</span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  same ? "text-fd-muted-foreground" : "font-medium text-amber-700 dark:text-amber-300",
                )}
              >
                {same ? <Check className="size-3.5 text-fd-primary" /> : <X className="size-3.5" />}
                {say(r.graph)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-fd-border px-4 py-3 text-sm text-fd-muted-foreground">
        {limit === DEFAULT
          ? "The live workflow agrees with the code on every decision, so it can be trusted to act."
          : limit < DEFAULT
            ? `At ${limit}, it would have stepped back where the code gave a pull request another round: you see each difference before the change acts on anything.`
            : `At ${limit}, it would have given another round where the code stepped back: you see each difference before the change acts on anything.`}
      </p>
    </div>
  );
}

export function shadowMarkdown(): string {
  const at = (l: number) => {
    const rows = SHADOW[String(l)] ?? [];
    return `${rows.filter((r) => r.code === r.graph).length} of ${rows.length}`;
  };
  return `**A workflow in shadow:** Radar's development workflow decided beside its code on ${SHADOW[String(DEFAULT)]?.length ?? 0} recorded step-back decisions and agreed on ${at(DEFAULT)}. Replayed with other limits: ${LIMITS.filter(
    (l) => l !== DEFAULT,
  )
    .map((l) => `stepping back after ${l} rounds agreed on ${at(l)}`)
    .join("; ")}.`;
}

export function ShadowCompare() {
  return asMarkdown() ? `\n${shadowMarkdown()}\n\n` : <ShadowView />;
}
