// A stream's hold, where it can't be missed: HELD, why, who held it, since and until, its scope (new work only, or
// everything with rounds on open PRs), and the resume action. One look on Home, the Workstreams list, a stream's page
// and the PRs page.
import { PauseIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, type HeldView, useAction } from "@/lib/api";
import { href } from "@/lib/router";
import { agoText, cn, when } from "@/lib/utils";

/** "agent:lead" is Radar; the person is "you"; anyone else by their name. */
export function heldBy(by: string | null): string {
  if (!by) return "someone";
  if (by === "agent:lead" || by.startsWith("agent:lead ")) return "Radar";
  if (by.startsWith("human:")) return "you";
  return by.replace(/^agent:/, "");
}

const label = (name: string) => (name === "general" ? "General" : name);
export const scopeText = (all: boolean) =>
  all ? "everything stops, rounds on open PRs included" : "new work only: rounds on open PRs still run";

function useResume(name: string) {
  return useAction(() => api<{ message: string }>("/api/streams/resume", { method: "POST", body: { name } }));
}

/** The full banner: on Home (one per held stream), and at the top of a stream's page. */
export function HoldBanner({
  name,
  held,
  overdue,
  link,
  className,
}: {
  name: string;
  held: HeldView;
  overdue?: boolean;
  /** Name the stream and link to its page (Home); a stream's own page leaves it out. */
  link?: boolean;
  className?: string;
}) {
  const resume = useResume(name);
  return (
    <section
      aria-label={`${label(name)} is held`}
      className={cn(
        "flex flex-col gap-2 rounded-lg border-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3",
        overdue ? "border-destructive/70 bg-destructive/10" : "border-warning/70 bg-warning/10",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span
          className={cn(
            "mt-0.5 flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-xs font-semibold tracking-wider text-white",
            overdue ? "bg-destructive" : "bg-warning",
          )}
        >
          <PauseIcon className="size-3" />
          HELD
        </span>
        <div className="min-w-0 text-sm">
          <div className="text-heading">
            {link ? (
              <a href={href("streams", name)} className="font-semibold text-heading">
                {label(name)}
              </a>
            ) : null}
            {link ? ": " : null}
            <span className="font-medium">{held.why || "no reason given"}</span>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            by {heldBy(held.by)} · since {when(held.since)} ({agoText(held.since)}) ·{" "}
            <span className={cn(overdue ? "font-medium text-destructive" : "")}>
              {held.until ? `until ${when(held.until)}` : "until resumed"}
            </span>
          </div>
          <div className={cn("mt-0.5 text-xs", held.all ? "font-medium text-warning" : "text-muted-foreground")}>{scopeText(held.all)}</div>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
        <Button size="sm" variant="outline" disabled={resume.isPending} onClick={() => resume.mutate()}>
          <PlayIcon />
          Resume
        </Button>
        <code className="text-[0.68rem] text-muted-foreground">radar stream resume {name}</code>
      </div>
    </section>
  );
}

/** The compact badge: on a Workstreams card, and on a PR whose stream is held. */
export function HoldBadge({ held, title, stops }: { held: HeldView; title?: string; stops?: boolean }) {
  const tip = [
    title,
    held.why,
    `by ${heldBy(held.by)}, since ${when(held.since)}`,
    held.until ? `until ${when(held.until)}` : "until resumed",
    scopeText(held.all),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span
      title={tip}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold tracking-wider",
        stops ? "bg-warning text-white" : "border border-warning/70 text-warning",
      )}
    >
      <PauseIcon className="size-2.5" />
      {stops ? "HELD · ROUNDS WAIT" : "HELD"}
    </span>
  );
}
