// Fit: matching work to the configurations that can do it (docs/plans/matching.md). This is its first step, recording:
// each ticket's profile (its kind of work, the facets of its difficulty, its size; `radar new … --kind --facets
// --size`, rescored with `radar fit score` and by a plan that lands), the graded outcome of its work once it ends, the
// reference set the scale is held to, and `radar fit report`. It changes no routing. Without this module tickets carry
// no profile, nothing is graded, and its tables stay, unread.
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE, OPERATING, TICKET_NOTES } from "../context/briefing.ts";
import type { Db } from "../data/db.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { RESOURCE_FIELDS, ResourceError } from "../resources/registry.ts";
import { DIFFICULTY_FACETS, WORK_KINDS } from "../tasks/rubric.ts";
import { FIT_COMMANDS, scoringOf } from "./cli.ts";
import * as profiles from "./data/fit-profiles.ts";
import { FIT_MIGRATIONS } from "./data/schema.ts";
import { plansDone } from "./data/work.ts";
import { FIT_INVARIANTS } from "./invariants.ts";
import { FACETS, KINDS } from "./kinds.ts";
import { gradeDue } from "./outcome.ts";
import { checkScoring, FitError, profileLine, rescoreFromPlan, score } from "./profile.ts";

/** How often the conductor job grades what ended and reads plans that landed. */
const EVERY_MS = 5 * 60_000;
const lastPass = new WeakMap<Db, number>();

/** Runs `f`, turning what the module refuses into the resource error every interface shows. */
const refused = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof FitError) throw new ResourceError(e.message);
    throw e;
  }
};

export default {
  id: "fit",
  doc: "each ticket's kind, difficulty and size, and how its work went: the record matching work to configurations learns from",
  register() {
    MODULE_SCHEMA.add(FIT_MIGRATIONS);
    INVARIANT_RULES.add(...FIT_INVARIANTS);
    WORK_KINDS.add(...KINDS);
    DIFFICULTY_FACETS.add(...FACETS);
    RESOURCE_FIELDS.add({
      resource: "ticket",
      fields: {
        kind: {
          type: "string",
          access: "rw",
          virtual: true,
          doc: "the kind of work (the fit module; radar fit kinds): code, research, writing, review, planning",
        },
        facets: {
          type: "string",
          access: "rw",
          virtual: true,
          doc: "how hard it is, facet=0..5 pairs (the fit module): coupling, openness, novelty, checkability, movement; e.g. coupling=3,openness=1",
        },
        size: { type: "string", access: "rw", virtual: true, doc: "an expert's time for the whole of it (the fit module): 45m, 2h, 1h30m" },
      },
      check: (c, v, id) => refused(() => checkScoring(c.db, id, scoringOf(v))),
      apply: (c, id, v) => void refused(() => score(c.db, c.actor, id, scoringOf(v))),
    });
    CONDUCTOR_JOBS.add({
      name: "fit",
      run: (c) => {
        const now = nowMs();
        const last = lastPass.get(c.db);
        if (last !== undefined && now - last < EVERY_MS) return;
        lastPass.set(c.db, now);
        for (const p of plansDone(c.db, (last ?? now - 30 * 86_400_000) - 3_600_000)) rescoreFromPlan(c.db, p);
        const n = gradeDue(c.db, now);
        if (n) c.log.info("fit.graded", `graded the work of ${n} ticket(s)`);
      },
    });
    MODULE_COMMANDS.add(...FIT_COMMANDS);
    TICKET_NOTES.add((db, ticket) => {
      const p = profiles.latest(db, ticket);
      return p ? profileLine(p) : null;
    });
    GLANCE.add(
      "- *Profiles of work*: `radar new … --kind code|research|writing|review|planning --facets coupling=n,openness=n,novelty=n,checkability=n,movement=n --size 45m` (every ticket you file: `radar fit kinds` gives each kind's anchors and what each facet asks, 0 to 5), `radar fit score <id> …` (again, when what it is turns out different), `radar fit show <id>`, `radar fit report` (how work went by kind, difficulty and size).",
    );
    OPERATING.add(
      "**Profile every ticket you file.** Give its kind (`--kind`), the facets of its difficulty (`--facets`, each 0 to 5: coupling, how many parts it touches; openness, how much is still to decide; novelty, whether there's a pattern to copy; checkability, whether a test proves it, high is easier; movement, whether the target shifts) and an expert's time for it (`--size 45m`). Score the work, not the model: a profile never names a configuration, and stakes go in `--risk`, not in difficulty. A brief with `Files:`, `Lines:` and a test is low on openness and high on checkability by construction. When a plan lands, Radar lowers the ticket's openness itself; when the work turns out different from what you scored, `radar fit score <id>` again (the old profile is kept). Radar grades how each ticket's work went once it ends, and `radar fit report` says how well the profiles predicted it.",
    );
  },
} satisfies Module;
