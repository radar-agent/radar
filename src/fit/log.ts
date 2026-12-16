// What the fit module's route advisor (src/fit/route.ts) keeps on a run's routing decision (`route_chosen`, under its
// advisor's `log`), and reading it back: `radar fit why`, `radar fit compare` and the fit-floor invariant read it.

import type { Check, Mode, Stakes } from "./settings.ts";

/** A candidate as judged: its fit (at the mean) and at p20, whether that cleared the floor, its cost, its expected cost
 *  at the mean fit, and its share of the choice. */
export type Judged = { route: string; fit: number; p20: number; cleared: boolean; cost: number; expected: number; share: number };
/** What the fit advisor keeps on a run's routing decision, under `log` (`radar fit why` reads it). */
export type FitLog = {
  mode: Exclude<Mode, "off">;
  kind: string;
  difficulty: number;
  size: number | null;
  stakes: Stakes;
  check: Check;
  floor: number;
  failureCost: number;
  failureFrom: "recorded" | "default";
  candidates: (Judged & { costFrom: "runs" | "price" | "unknown" })[];
  /** Configurations its kind's work can't use, and why. */
  needs?: { route: string; why: string }[];
  /** Configurations the fit has no ability for at this kind: no opinion on them. */
  unjudged?: string[];
  pick: string;
  runnerUp: string | null;
  p: number;
  noFit: boolean;
  /** What runs without fit choosing: the first of the list it was given that can start now. */
  listed: string | null;
};

/** The fit advisor's log on a routing decision, if it left one. */
export const fitLogOf = (choice: { advisors?: { by: string; log?: Record<string, unknown> }[] }): FitLog | null =>
  (choice.advisors?.find((a) => a.by === "fit")?.log as FitLog | undefined) ?? null;
