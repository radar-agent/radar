import { Callout } from "fumadocs-ui/components/callout";
import { Card, Cards } from "fumadocs-ui/components/card";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import type { ReactNode } from "react";
import { Annotated } from "./annotated";
import { AutonomyDial } from "./autonomy-dial";
import { Checkpoints } from "./checkpoints";
import { DataFlow } from "./data-flow";
import { Flow } from "./flow";
import { Harness, HarnessPicker, HarnessTabs, RememberHarness } from "./harness";
import { PlugBoard } from "./plug-board";
import { Replay } from "./replay";
import { StreamShares } from "./stream-shares";
import { TicketJourney } from "./ticket-journey";
import { VersionCompare } from "./version-compare";

/** What the terminal prints, set apart from what you type. */
function Output({ children, title = "Output" }: { children: ReactNode; title?: string }) {
  return (
    <div className="radar-output my-4 rounded-r-lg bg-fd-card/60 [&_figure]:my-0">
      <div className="plot-label px-3 pt-2 text-fd-muted-foreground">{title}</div>
      {children}
    </div>
  );
}

/** A diagram from assets/docs/: on its own dark ground, like the logo, so it reads in both themes. */
function Diagram({ src, alt }: { src: string; alt: string }) {
  return (
    <figure className="not-prose my-6 overflow-hidden rounded-xl border border-fd-border bg-[#070808]">
      <img src={src} alt={alt} className="w-full" loading="lazy" />
    </figure>
  );
}

/** A screenshot of Radar's web UI from assets/docs/screenshots/, in a window frame, with what it shows underneath. */
function Screenshot({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  return (
    <figure className="not-prose my-6">
      <div className="overflow-hidden rounded-xl border border-fd-border bg-[#0f1110] shadow-xl shadow-black/20">
        <div className="flex items-center gap-1.5 border-b border-white/10 px-3 py-2">
          <span className="size-2 rounded-full bg-white/15" />
          <span className="size-2 rounded-full bg-white/15" />
          <span className="size-2 rounded-full bg-white/15" />
        </div>
        <a href={`/screenshots/${src}`} target="_blank" rel="noopener" title="Open full size">
          <img src={`/screenshots/${src}`} alt={alt} className="w-full" loading="lazy" />
        </a>
      </div>
      {caption ? <figcaption className="mt-2 text-center text-sm text-fd-muted-foreground">{caption}</figcaption> : null}
    </figure>
  );
}

/** The explainers and diagrams: each renders its own Markdown for agents (asMarkdown), so source.ts passes them to
 *  getText("processed"). */
export const explainers = {
  Annotated,
  TicketJourney,
  AutonomyDial,
  DataFlow,
  Flow,
  StreamShares,
  Replay,
  Checkpoints,
  PlugBoard,
  VersionCompare,
};

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Steps,
    Step,
    Tabs,
    Tab,
    Callout,
    Card,
    Cards,
    Harness,
    HarnessTabs,
    HarnessPicker,
    RememberHarness,
    Output,
    Diagram,
    Screenshot,
    ...explainers,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
