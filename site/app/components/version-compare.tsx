// <VersionCompare />: a changed version of a workflow asked the same decisions the live one made, before it acts on
// anything. The decisions are site/app/data/replays.json's `compare`: pull requests' rounds decided by the development
// workflow's step-back rule (src/tasks/loop.ts) with the live version's limit and with each version the person saved
// with another (scripts/docs/replays.ts).
import { asMarkdown } from "fumadocs-core/server";
import { Check, X } from "lucide-react";
import { useState } from "react";
import data from "@/data/replays.json";
import { cn } from "@/lib/cn";

type Decision = { pr: string; round: number; live: string; version: string };
const COMPARE = data.compare as Record<string, Decision[]>;
const LIMITS = Object.keys(COMPARE)
  .map(Number)
  .sort((a, b) => a - b);
const DEFAULT = 3;

const WORDS: Record<string, string> = {
  round: "another round",
  budget: "step back: too many rounds",
  "check-failing": "step back: a check keeps failing",
  "finding-back": "step back: a problem came back",
};
const say = (c: string) => WORDS[c] ?? c;

function CompareView() {
  const [limit, setLimit] = useState(DEFAULT);
  const rows = [...(COMPARE[String(limit)] ?? [])].sort((a, b) => Number(a.live === a.version) - Number(b.live === b.version));
  const agree = rows.filter((r) => r.live === r.version).length;
  return (
    <div data-capture="compare" className="overflow-hidden rounded-xl border border-fd-border bg-fd-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-fd-border px-4 py-3">
        <label htmlFor="compare-limit" className="text-sm text-fd-foreground">
          Step back after
        </label>
        <input
          id="compare-limit"
          type="range"
          min={LIMITS[0]}
          max={LIMITS[LIMITS.length - 1]}
          step={1}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className="w-32 accent-[var(--color-fd-primary)]"
        />
        <span className="font-mono text-sm text-fd-foreground">
          {limit} rounds{limit === DEFAULT ? " (the live version)" : " (a new version)"}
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
        <span>The live version chose</span>
        <span>This version would</span>
      </div>
      <ul className="max-h-80 overflow-y-auto px-4 pb-3">
        {rows.map((r) => {
          const same = r.live === r.version;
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
              <span className="text-fd-muted-foreground">{say(r.live)}</span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  same ? "text-fd-muted-foreground" : "font-medium text-amber-700 dark:text-amber-300",
                )}
              >
                {same ? <Check className="size-3.5 text-fd-primary" /> : <X className="size-3.5" />}
                {say(r.version)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-fd-border px-4 py-3 text-sm text-fd-muted-foreground">
        {limit === DEFAULT
          ? "This is the live version: what it chose on each pull request's rounds. Move the slider to ask a changed version the same questions."
          : limit < DEFAULT
            ? `At ${limit}, it would have stepped back where the live version gave a pull request another round. You see each difference before the change acts on anything.`
            : `At ${limit}, it would have given another round where the live version stepped back. You see each difference before the change acts on anything.`}
      </p>
    </div>
  );
}

export function compareMarkdown(): string {
  const at = (l: number) => {
    const rows = COMPARE[String(l)] ?? [];
    return `${rows.filter((r) => r.live === r.version).length} of ${rows.length}`;
  };
  return `**A changed version, asked first:** Radar's development workflow made ${COMPARE[String(DEFAULT)]?.length ?? 0} recorded step-back decisions. Asked the same questions, versions with other limits: ${LIMITS.filter(
    (l) => l !== DEFAULT,
  )
    .map((l) => `stepping back after ${l} rounds agreed with it on ${at(l)}`)
    .join("; ")}.`;
}

export function VersionCompare() {
  return asMarkdown() ? `\n${compareMarkdown()}\n\n` : <CompareView />;
}
