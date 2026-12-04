// Effort levels: how hard a model thinks. A leaf module (no imports), so every harness adapter can name its levels at
// load time without an import cycle.
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** The level of `levels` that stands in for `requested`: the requested one when it's there, else the nearest below it,
 *  else the lowest. How a run's effort is chosen (effortFor, src/harness/catalog.ts) and how a harness that takes
 *  fewer levels hears one it doesn't (effortArg, src/harness/kit.ts: Grok Build's high for xhigh and max, Claude Code's
 *  low for off and minimal). Null when `levels` is empty. */
export function nearestEffort(levels: readonly EffortLevel[], requested: EffortLevel): EffortLevel | null {
  const rank = (e: EffortLevel) => EFFORT_LEVELS.indexOf(e);
  if (levels.includes(requested)) return requested;
  const below = levels.filter((e) => rank(e) <= rank(requested)).sort((a, b) => rank(b) - rank(a))[0];
  return below ?? [...levels].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
