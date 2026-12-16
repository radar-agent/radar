// Public evidence about models, from sources outside Radar (docs/plans/matching.md, "A configuration's ability"):
// benchmark results that give a starting guess at a model's ability before Radar has run it (ABILITY_PRIORS), and
// facts about it that say what work it can take at all (MODEL_FACTS: context, modalities, tool calls, price). Both are
// registries modules fill, so a team's own benchmark is a source like any other. Sources name models by their
// canonical id (canonicalModel), the join key every source and every configuration's model meet on.
import { point } from "../lib/modules.ts";

/** How a source reaches the internet: the global fetch where Radar runs, recorded responses in tests. */
export type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/** A prior on one model, on Radar's 1–100 scales: its ability at a kind of work (`*`: every kind) or its horizon (the
 *  size it does half the time). `weight`: what it's worth in runs before discounts; `measured`: when the result was
 *  taken (ms). The flags discount it: `vendor` (reported by the model's maker), `scaffold` (scored with one agent's
 *  scaffold), `saturated` (a benchmark the best models all top out on). */
export type AbilityPrior = {
  model: string;
  kind: string;
  axis: "ability" | "horizon";
  mean: number;
  weight: number;
  benchmark: string;
  /** The benchmark's own number the mean came from. */
  score: number;
  measured: number;
  vendor?: boolean;
  scaffold?: boolean;
  saturated?: boolean;
};

/** A source of priors: `fetch` reads it (only the fit module's daily job and `radar fit priors refresh` call it) and
 *  returns priors for the models it could name; a model it can't name canonically is left out, never guessed.
 *  `credit`: the attribution its licence asks for. */
export type AbilityPriorSource = {
  id: string;
  label: string;
  doc: string;
  credit?: string;
  fetch: (get: Fetch, now: number) => Promise<AbilityPrior[]>;
};
export const ABILITY_PRIORS = point<AbilityPriorSource>("ability-priors");

/** What a model can take, as a source states it: context and output limits in tokens, input and output modalities,
 *  whether it calls tools and reasons, price in dollars per million tokens, its family (`claude-opus`) and release
 *  date (`YYYY-MM-DD`). Facts fill a task's needs, never its ability. */
export type ModelFacts = {
  model: string;
  name?: string;
  family?: string;
  released?: string;
  context?: number;
  output?: number;
  input?: string[];
  outputs?: string[];
  tools?: boolean;
  reasoning?: boolean;
  price?: { input: number; output: number };
};
export type ModelFactsSource = { id: string; label: string; doc: string; fetch: (get: Fetch, now: number) => Promise<ModelFacts[]> };
export const MODEL_FACTS = point<ModelFactsSource>("model-facts");

/** Variant suffixes a router adds to a model's id that don't change the model (`deepseek/deepseek-r1:free`). */
const VARIANTS = /:(free|beta|extended|thinking|nitro|floor|online|exacto)$/;

/** A model's canonical id: lower case, without the provider (`anthropic/`), a variant suffix, an effort suffix
 *  (`_high`) or a dated snapshot (`-20251101`), dots and spaces as hyphens. `Claude Opus 4.6`,
 *  `anthropic/claude-opus-4.6` and `claude-opus-4-6_high` are all `claude-opus-4-6`. */
export function canonicalModel(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(VARIANTS, "")
    .replace(/^.*\//, "")
    .replace(/_.*$/, "")
    .replace(/[\s.:]+/g, "-")
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
