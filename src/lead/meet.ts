// `radar meet`: the get-to-know-you conversation. The interviewer gets the guidance brief and, if you've met before,
// what Radar already knows, so it updates rather than repeats.
import { gapsSection, personSection } from "../context/compile.ts";
import * as beliefs from "../data/tables/beliefs.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import { readLayered } from "../lib/layers.ts";
import { nowMs } from "../lib/time.ts";
import { type AttendedCtx, runInteractive } from "./attended.ts";

/** Runs the conversation; returns its exit code and how many things Radar learned about you. */
export function meet(c: AttendedCtx): { code: number; learned: number } {
  const brief = readLayered(c.home, "prompts", "interview.md") ?? "";
  const known = [personSection(c.db, 1200), gapsSection(c.db, c.home)].filter(Boolean).join("\n\n");
  const task = [
    known
      ? "You've met this person before. Here's what Radar already knows; confirm what's still true, update what changed, and fill gaps. Don't ask again what's here."
      : "This is your first conversation with this person. Introduce yourself in two sentences (who Radar is, what it can do for them), then start getting to know them. Offer to skip straight to a demo.",
    known,
    brief,
  ]
    .filter(Boolean)
    .join("\n\n");
  const before = beliefs.count(c.db, { note: "me" });
  const code = runInteractive(c, "interviewer", task);
  const after = beliefs.count(c.db, { note: "me" });
  jobRuns.insert(c.db, { job: "interview", at: nowMs(), status: "ok", note: `${after - before} beliefs` });
  return { code, learned: after - before };
}
