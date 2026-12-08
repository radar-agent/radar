// <Flow title steps exits? />: a path through Radar, top to bottom, declared in the page as plain literals so the
// page's Markdown for agents is the same path as a numbered list (flowMarkdown). A step is one node or several side by
// side (`items`); it may have a way off the path (`out`) and start a new place (`zone`: this machine, your git host).
// `exits` are where the path can end. Write every value as a literal: numbers and "double-quoted" strings.
import { asMarkdown } from "fumadocs-core/server";
import { cn } from "@/lib/cn";
import { type FlowNode, type FlowProps, type FlowTone, flowMarkdown } from "@/lib/explainers";
import { Frame } from "./explainer-ui";

const TONE: Record<FlowTone, { box: string; text: string; dot: string }> = {
  ok: { box: "border-fd-primary/50 bg-fd-primary/8", text: "text-fd-primary", dot: "bg-fd-primary" },
  deny: { box: "border-rose-500/45 bg-rose-500/6", text: "text-rose-700 dark:text-rose-300", dot: "bg-rose-500" },
  wait: { box: "border-amber-500/50 bg-amber-500/6", text: "text-amber-700 dark:text-amber-300", dot: "bg-amber-500" },
  neutral: { box: "border-fd-border bg-fd-background", text: "text-fd-muted-foreground", dot: "bg-fd-muted-foreground" },
};

function FlowView({ title = "How it goes", steps, exits, exitsLabel = "Then one of" }: FlowProps) {
  return (
    <Frame label={title}>
      <div className="@container p-4 @xl:p-5">
        <ol className="flex flex-col">
          {steps.map((s, i) => {
            const before = steps
              .slice(0, i)
              .filter((x) => x.zone)
              .at(-1)?.zone;
            const zone = s.zone && s.zone !== before ? s.zone : null;
            const last = i === steps.length - 1 && !exits?.length;
            return (
              <li key={s.label}>
                {zone ? (
                  <div className={cn("flex items-center gap-2", i > 0 ? "pt-1 pb-3" : "pb-3")}>
                    <span className="plot-label whitespace-nowrap text-fd-primary">{zone}</span>
                    <span className="h-px flex-1 border-t border-dashed border-fd-primary/40" />
                  </div>
                ) : null}
                <div className="grid grid-cols-[1.75rem_1fr] gap-x-3">
                  <div className="flex flex-col items-center">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-fd-primary/60 bg-fd-primary/10 font-mono text-xs font-semibold text-fd-primary">
                      {i + 1}
                    </span>
                    {last ? null : <span className="w-0.5 flex-1 bg-gradient-to-b from-fd-primary/50 to-fd-primary/20" />}
                  </div>
                  <div className={cn("min-w-0", last ? "pb-1" : "pb-4")}>
                    <div className={cn("grid gap-2", s.out && "@xl:grid-cols-[1fr_minmax(0,15rem)] @xl:items-start")}>
                      <Node n={s} main />
                      {s.out ? <Out n={s.out} /> : null}
                    </div>
                    {s.items?.length ? (
                      <div className="mt-2 grid gap-2 @md:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]">
                        {s.items.map((it) => (
                          <Node key={it.label} n={it} small />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        {exits?.length ? (
          <div className="grid grid-cols-[1.75rem_1fr] gap-x-3">
            <div className="flex justify-center">
              <span className="mt-0 h-4 w-0.5 bg-fd-primary/30" />
            </div>
            <div className="plot-label pt-0.5 text-fd-muted-foreground">{exitsLabel}</div>
            <div />
            <div className={cn("mt-2 grid gap-2", exits.length > 1 && "@md:grid-cols-2", exits.length > 2 && "@2xl:grid-cols-3")}>
              {exits.map((e) => (
                <Exit key={e.label} n={e} />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Frame>
  );
}

function Code({ children }: { children: string }) {
  return (
    <code className="mt-1.5 inline-block max-w-full rounded border border-fd-border bg-fd-background px-1.5 py-0.5 align-top font-mono text-[0.72rem] leading-snug text-fd-foreground [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

function Node({ n, main, small }: { n: FlowNode; main?: boolean; small?: boolean }) {
  const t = n.tone ? TONE[n.tone] : null;
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border px-3 py-2",
        t ? t.box : main ? "border-fd-border bg-fd-card" : "border-fd-border bg-fd-background",
      )}
    >
      <div className={cn("font-medium text-fd-foreground", small ? "font-mono text-[0.78rem]" : "text-[0.92rem]")}>{n.label}</div>
      {n.body ? <p className="mt-0.5 text-[0.82rem] leading-snug text-fd-muted-foreground">{n.body}</p> : null}
      {n.code ? <Code>{n.code}</Code> : null}
    </div>
  );
}

function Out({ n }: { n: FlowNode }) {
  const t = TONE[n.tone ?? "deny"];
  return (
    <div className={cn("relative min-w-0 rounded-lg border border-dashed px-3 py-2 text-[0.8rem]", t.box)}>
      <div className={cn("flex items-center gap-1.5 font-medium", t.text)}>
        <span aria-hidden="true">↳</span>
        {n.label}
      </div>
      {n.body ? <p className="mt-0.5 leading-snug text-fd-muted-foreground">{n.body}</p> : null}
      {n.code ? <Code>{n.code}</Code> : null}
    </div>
  );
}

function Exit({ n }: { n: FlowNode }) {
  const t = TONE[n.tone ?? "neutral"];
  return (
    <div className={cn("min-w-0 rounded-lg border px-3 py-2.5", t.box)}>
      <div className={cn("flex items-center gap-2 text-[0.92rem] font-semibold", t.text)}>
        <span className={cn("size-2 shrink-0 rounded-full", t.dot)} />
        {n.label}
      </div>
      {n.body ? <p className="mt-1 text-[0.82rem] leading-snug text-fd-muted-foreground">{n.body}</p> : null}
      {n.code ? <Code>{n.code}</Code> : null}
    </div>
  );
}

/** In the page's Markdown for agents (asMarkdown), the path as a numbered list. */
export function Flow(props: FlowProps) {
  return asMarkdown() ? `\n${flowMarkdown(props)}\n\n` : <FlowView {...props} />;
}
