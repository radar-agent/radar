// <StreamShares stream="catalog" workers={3} reserve={1} repo="my-app" checkouts={2} reserved={1} />: how a
// workstream's reserve and General split this machine's workers and a repo's checkouts, and what lending changes
// when the stream has nothing ready (src/tasks/streams.ts, StreamRoom). The reader switches between the cases.
import { asMarkdown } from "fumadocs-core/server";
import { useId, useState } from "react";
import { cn } from "@/lib/cn";
import { SHARES_DEFAULTS, type SharesProps, sharesMarkdown } from "@/lib/explainers";
import { Frame, Label } from "./explainer-ui";

type Slot = { owner: "stream" | "general"; state: string; tone: "stream" | "general" | "idle" | "lent" };

function StreamSharesView(props: Partial<SharesProps>) {
  const { stream, workers, reserve, repo, checkouts, reserved } = { ...SHARES_DEFAULTS, ...props };

  const [ready, setReady] = useState(true);
  const [lend, setLend] = useState(false);
  const id = useId();
  const lent = !ready && lend;

  const slots = (total: number, mine: number, what: string): Slot[] =>
    Array.from({ length: total }, (_, i) => {
      if (i >= mine) return { owner: "general", state: `a General ${what}`, tone: "general" };
      if (ready) return { owner: "stream", state: `a ${stream} ${what}`, tone: "stream" };
      if (lent) return { owner: "stream", state: `lent: a General ${what}`, tone: "lent" };
      return { owner: "stream", state: `idle: waits for ${stream} work`, tone: "idle" };
    });

  return (
    <Frame label={`The ${stream} workstream and General`}>
      <div className="@container">
        <div className="flex flex-col gap-3 border-b border-fd-border p-4 @lg:flex-row @lg:items-center @lg:gap-8">
          <fieldset>
            <legend className="mb-1.5 text-xs text-fd-muted-foreground">Right now, {stream}</legend>
            <div className="flex rounded-md border border-fd-border p-0.5">
              {[
                [true, "has work ready"],
                [false, "has nothing ready"],
              ].map(([v, t]) => (
                <label
                  key={String(v)}
                  className={cn(
                    "cursor-pointer rounded px-2.5 py-1 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-fd-ring",
                    ready === v ? "bg-fd-primary/15 text-fd-foreground" : "text-fd-muted-foreground hover:text-fd-foreground",
                  )}
                >
                  <input
                    type="radio"
                    name={`${id}-ready`}
                    className="sr-only"
                    checked={ready === v}
                    onChange={() => setReady(v as boolean)}
                  />
                  {t as string}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            role="switch"
            aria-checked={lend}
            onClick={() => setLend(!lend)}
            className="inline-flex items-center gap-2 self-start rounded-md text-sm text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring @lg:self-auto"
          >
            <span
              className={cn(
                "relative h-5 w-9 rounded-full border transition-colors",
                lend ? "border-fd-primary bg-fd-primary" : "border-fd-border bg-fd-muted",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 size-3.5 rounded-full transition-all motion-reduce:transition-none",
                  lend ? "left-[1.1rem] bg-fd-primary-foreground" : "left-0.5 bg-fd-muted-foreground",
                )}
              />
            </span>
            It lends <code className="font-mono text-xs text-fd-muted-foreground">--lend</code>
          </button>
        </div>

        <div className="grid gap-5 p-4 @xl:p-5">
          <Row title={`This machine's ${workers} workers`} slots={slots(workers, reserve, "ticket")} stream={stream} />
          <Row title={`${repo}'s ${checkouts} checkouts`} slots={slots(checkouts, reserved, "ticket's working copy")} stream={stream} />
          <p className="text-sm text-fd-muted-foreground" aria-live="polite">
            {ready
              ? `Only ${stream}'s tickets use its reserve, so its work never waits behind General's. A ${stream} ticket may also take a free General worker when its reserve is busy.`
              : lent
                ? `${stream} has nothing ready and lends, so General's work borrows its idle reserve. A borrowed worker finishes its run, and the reserve comes back to ${stream} when that run ends.`
                : `${stream} has nothing ready and doesn't lend, so its reserve sits idle until ${stream} has work.`}
          </p>
        </div>
      </div>
    </Frame>
  );
}

function Row({ title, slots, stream }: { title: string; slots: Slot[]; stream: string }) {
  return (
    <div>
      <Label>{title}</Label>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
        {slots.map((s, i) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: slots are positions, and never reorder
            key={i}
            className={cn(
              "rounded-lg border px-3 py-2 transition-colors duration-300 motion-reduce:transition-none",
              s.tone === "stream" && "border-fd-primary/60 bg-fd-primary/10",
              s.tone === "lent" && "border-dashed border-fd-primary/60 bg-fd-background",
              s.tone === "idle" && "border-dashed border-fd-border bg-fd-background",
              s.tone === "general" && "border-fd-border bg-fd-card",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <span
                className={cn(
                  "whitespace-nowrap font-mono text-[0.68rem]",
                  s.owner === "stream" ? "text-fd-primary" : "text-fd-muted-foreground",
                )}
              >
                {s.owner === "stream" ? `${stream} · reserved` : "General"}
              </span>
              {s.tone === "lent" ? <span className="whitespace-nowrap font-mono text-[0.68rem] text-fd-primary">→ General</span> : null}
            </div>
            <div className={cn("mt-1 text-[0.82rem] leading-snug", s.tone === "idle" ? "text-fd-muted-foreground" : "text-fd-foreground")}>
              {s.state}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** In the page's Markdown for agents (asMarkdown), the split as a list. */
export function StreamShares(props: Partial<SharesProps>) {
  return asMarkdown() ? `\n${sharesMarkdown({ ...SHARES_DEFAULTS, ...props })}\n\n` : <StreamSharesView {...props} />;
}
