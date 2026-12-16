// The trackers Radar knows: one adapter each (src/trackers/<name>/), the same contract (tracker.ts). Adding one is its
// folder and its line here.

import { linear } from "./linear/index.ts";
import type { Tracker } from "./tracker.ts";

const BUILT_IN: Tracker[] = [linear];
const extra: Tracker[] = [];

export const allTrackers = (): Tracker[] => [...BUILT_IN, ...extra];
export const trackerByName = (name: string): Tracker | null => allTrackers().find((t) => t.name === name) ?? null;

/** Adds a tracker beside the built-in ones (a test's fake); returns how to take it out again. */
export function addTracker(t: Tracker): () => void {
  extra.push(t);
  return () => {
    const i = extra.indexOf(t);
    if (i >= 0) extra.splice(i, 1);
  };
}
