// Fit: matching work to the configurations that can do it (docs/plans/matching.md). Its first three steps: recording
// each ticket's profile (its kind of work, the facets of its difficulty, its size; `radar new … --kind --facets
// --size`, rescored with `radar fit score` and by a plan that lands), the graded outcome of its work once it ends, the
// reference set the scale is held to, and `radar fit report`; learning each configuration's ability per kind and
// horizon from those outcomes, with public priors (Epoch AI) and model facts (OpenRouter, models.dev) read daily,
// refit daily (`radar fit abilities`, `radar fit compare`); and choosing a run's configuration among its role's by
// needs, the person's floors and expected cost (route.ts), in shadow until the person turns it on (`radar fit
// routing`, `radar fit why`). Without this module tickets carry no profile, nothing is graded, learned or chosen by
// fit, every role runs its list as written, and its tables stay, unread.
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { MOVE_UP, PREPARE_FIRST } from "../conductor/small.ts";
import { GLANCE, OPERATING, TICKET_NOTES } from "../context/briefing.ts";
import type { Db } from "../data/db.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { ABILITY_PRIORS, MODEL_FACTS } from "../harness/priors.ts";
import { ROUTE_ADVISORS } from "../harness/routes.ts";
import { NEWS } from "../lead/wake.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { RESOURCE_FIELDS, ResourceError } from "../resources/registry.ts";
import { DIFFICULTY_FACETS, WORK_KINDS } from "../tasks/rubric.ts";
import { STAGES } from "../tasks/stages.ts";
import { fitDue, refit, refreshSources, sourcesDue } from "./abilities.ts";
import { FIT_COMMANDS, scoringOf } from "./cli.ts";
import * as profiles from "./data/fit-profiles.ts";
import { plansDone } from "./data/work.ts";
import { FIT_INVARIANTS } from "./invariants.ts";
import { FACETS, KINDS } from "./kinds.ts";
import { fitLogOf } from "./log.ts";
import { gradeDue } from "./outcome.ts";
import { checkScoring, FitError, profileLine, rescoreFromPlan, score } from "./profile.ts";
import { advanceTrees, CHECK_STAGE, chunkMovesUp, prepareByFit } from "./reduce.ts";
import { adviseFit } from "./route.ts";
import { PERSON_ONLY } from "./settings.ts";
import { EPOCH } from "./sources/epoch.ts";
import { MODELS_DEV } from "./sources/models-dev.ts";
import { OPENROUTER } from "./sources/openrouter.ts";

/** How often the conductor job grades what ended and reads plans that landed. */
const EVERY_MS = 5 * 60_000;
const lastPass = new WeakMap<Db, number>();
/** Databases whose sources are being read now: a read runs beside the loop, never in it. */
const reading = new WeakSet<Db>();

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
  doc: "each ticket's kind, difficulty and size, how its work went, what each configuration can do, and choosing among a role's configurations by it",
  register() {
    MODULE_SCHEMA.add(new URL("./data/migrations/", import.meta.url));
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
        if (c.fetch && !reading.has(c.db) && sourcesDue(c.db, now)) {
          reading.add(c.db);
          void refreshSources(c.db, c.fetch, now)
            .then((got) => {
              for (const g of got)
                if (g.error) c.log.warn("fit.source_failed", `${g.id}: ${g.error}`);
                else c.log.info("fit.source_read", `${g.id}: ${g.rows} ${g.what === "priors" ? "prior(s)" : "model(s)"}`);
            })
            .catch((e: Error) => c.log.warn("fit.source_failed", e.message))
            .finally(() => reading.delete(c.db));
        }
        if (fitDue(c.db, now)) {
          const f = refit(c.db, c.cfg, { now });
          c.log.info(
            "fit.refit",
            `fit abilities from ${f.fit.outcomes} outcome(s) in ${f.fit.ms}ms${f.moves.length ? `; ${f.moves.length} ceiling(s) moved` : ""}`,
          );
        }
      },
    });
    ABILITY_PRIORS.add(EPOCH);
    MODEL_FACTS.add(OPENROUTER, MODELS_DEV);
    NEWS.add({
      kind: "fit_ceiling_moved",
      quiet: true,
      text: (p) => {
        const moves = (Array.isArray(p.moves) ? p.moves : []) as { route: string; kind: string; from: number; to: number; runs: number }[];
        if (!moves.length) return null;
        const shown = moves
          .slice(0, 5)
          .map((m) => `${m.route} at ${m.kind} ${Math.round(m.from)} → ${Math.round(m.to)} (${m.runs} runs here)`)
          .join("; ");
        return `the newest fit moved ${moves.length} configuration ceiling(s) by 10 points or more: ${shown}${moves.length > 5 ? "; …" : ""}. radar fit abilities shows them all; it's advisory, so weigh it when you set or suggest a role's list`;
      },
    });
    MODULE_COMMANDS.add(...FIT_COMMANDS);
    // First in the chain: it filters and orders a role's list by fit; other advisors (an experiment's challenger) act
    // on what it let through.
    ROUTE_ADVISORS.add({ id: "fit", order: 10, advise: adviseFit });
    NEWS.add({
      kind: "route_chosen",
      quiet: true,
      text: (p, e) => {
        const log = fitLogOf(p as { advisors?: { by: string; log?: Record<string, unknown> }[] });
        if (log?.mode !== "on" || !log.noFit) return null;
        const best = log.candidates.find((c) => c.route === log.pick);
        return `${e.ticket ?? "a ticket"} started on ${String(p.route)} as it is, as chosen after reducing and splitting it stopped: nothing its role may use clears the ${log.floor} floor for its ${log.kind} work at difficulty ${log.difficulty}${log.size !== null ? `, size ${log.size}` : ""} (the likeliest, ${log.pick}, has ${best?.p20 ?? "?"} at its cautious end). Watch it: radar fit tree ${e.ticket ?? "<ticket>"}`;
      },
    });
    // Work nothing clears is held and reduced, split or stopped before it starts (reduce.ts), only while routing is
    // on; in shadow it says what it would have done.
    PREPARE_FIRST.add({ id: "fit", first: (c, t, run) => prepareByFit(c.db, t, run.choice) });
    MOVE_UP.add({ id: "fit", movesUp: (db, ticket) => chunkMovesUp(db, ticket) });
    STAGES.add({
      id: CHECK_STAGE,
      title: "Integration check",
      about: "A fresh-eyes check that the chunks a split made work together: the whole's tests and the combined change, read-only.",
      role: "reviewer",
      runs: "ticket",
      gated: false,
      readOnly: true,
      commits: false,
      usage: "run",
      frontier: true,
      next: [
        { to: "done", when: "passes: the split ticket is done" },
        { to: "lead", when: "fails: the stop rules ask" },
      ],
    });
    CONDUCTOR_JOBS.add({
      name: "fit-trees",
      run: (c) => {
        for (const line of advanceTrees(c.db)) c.log.info("fit.tree", line);
      },
    });
    const tree = (_p: Record<string, unknown>, e: { ticket?: string | null }) => `radar fit tree ${e.ticket ?? "<ticket>"}`;
    NEWS.add(
      {
        kind: "fit_reduced",
        quiet: true,
        text: (p, e) =>
          `nothing its role may use clears ${e.ticket} (${String(p.axis)}), so it isn't run as it is: ${p.research ? `research ${String(p.research)} and then ` : ""}a plan ${String(p.plan)} block it, and it's rescored and routed again once they land (${String(p.why)}). ${tree(p, e)}`,
      },
      {
        kind: "fit_split",
        quiet: true,
        text: (p, e) =>
          `${e.ticket} is past every horizon (${String(p.axis)}), so it's split: ${String(p.split)} proposes its chunks. ${tree(p, e)}`,
      },
      {
        kind: "fit_chunks",
        quiet: true,
        text: (p, e) => {
          const cs = (Array.isArray(p.chunks) ? p.chunks : []) as { id: string; after: string[] }[];
          return `${e.ticket} is split into ${cs.length} chunk(s), ${cs.filter((c) => !c.after.length).length} starting side by side: ${cs.map((c) => c.id).join(", ")}. It closes once they're done and an integration check passes. ${tree(p, e)}`;
        },
      },
      {
        kind: "fit_checked",
        quiet: true,
        text: (p, e) => (p.pass ? `${e.ticket}'s chunks work together (integration check ${String(p.check)} passed): it's done` : null),
      },
      {
        kind: "fit_found",
        quiet: true,
        text: (p, e) =>
          `${String(p.chunk)}, a chunk of ${e.ticket}, found: ${((p.found as string[]) ?? []).join("; ")}${(p.told as string[])?.length ? `. Added to the briefs of ${(p.told as string[]).join(", ")}` : ""}. If it changes what the other chunks should do, re-brief them`,
      },
      {
        kind: "fit_stopped",
        text: (p, e) =>
          `reducing and splitting ${e.ticket} stopped (${String(p.rule)}): ${String(p.why)}. It waits in the backlog on ${String(p.ask)}, in ${p.for === "lead" ? "your inbox (the person's, if you don't answer)" : "the person's inbox"}: run it as it is (radar fit run ${e.ticket} --why "…") or cancel it. ${tree(p, e)}`,
      },
      {
        kind: "fit_would",
        quiet: true,
        text: (p, e) =>
          `nothing ${e.ticket}'s role may use clears it (${String(p.axis)}, difficulty ${String(p.difficulty)}${p.size !== null && p.size !== undefined ? `, size ${String(p.size)}` : ""}); with routing on, Radar would ${p.act === "stop" ? `stop and ask (${String(p.rule)})` : p.act} before it ran (${String(p.why)}). In shadow it ran as its role's list says${p.ran ? `, on ${String(p.ran)}` : ""}`,
      },
    );
    // How Radar chooses configurations by fit, and its floors, are the person's: an agent lowering a floor would decide
    // how much risk its own work runs. src/fit/settings.ts refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+fit(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(routing\s+(off|shadow|on)\b|floor\b|limits\s+-)/,
      reason: `${PERSON_ONLY}. Tell them what you'd change and why (they run radar fit routing off|shadow|on, radar fit floor …, radar fit limits …)`,
    });
    TICKET_NOTES.add((db, ticket) => {
      const p = profiles.latest(db, ticket);
      return p ? profileLine(p) : null;
    });
    GLANCE.add(
      "- *Profiles of work*: `radar new … --kind code|research|writing|review|planning --facets coupling=n,openness=n,novelty=n,checkability=n,movement=n --size 45m` (every ticket you file: `radar fit kinds` gives each kind's anchors and what each facet asks, 0 to 5), `radar fit score <id> …` (again, when what it is turns out different), `radar fit show <id>`, `radar fit report` (how work went by kind, difficulty and size), `radar fit abilities [--kind k]` (each configuration's ceiling and horizon, learned), `radar fit why <id>` (why a run started on its configuration, and what fit would have chosen), `radar fit compare` (choosing by them, judged on logged choices), `radar fit routing` (whether fit chooses, and the floors: the person's), `radar fit tree <id>` (what work nothing cleared was reduced or split into, and why it stopped), `radar fit run <id> --why \"…\"` (run it as it is, once the stop rules asked), `radar fit limits` (depth and budget for that: the person's).",
    );
    OPERATING.add(
      "**Profile every ticket you file.** Give its kind (`--kind`), the facets of its difficulty (`--facets`, each 0 to 5: coupling, how many parts it touches; openness, how much is still to decide; novelty, whether there's a pattern to copy; checkability, whether a test proves it, high is easier; movement, whether the target shifts) and an expert's time for it (`--size 45m`). Score the work, not the model: a profile never names a configuration, and stakes go in `--risk`, not in difficulty. A brief with `Files:`, `Lines:` and a test is low on openness and high on checkability by construction. When a plan lands, Radar lowers the ticket's openness itself; when the work turns out different from what you scored, `radar fit score <id>` again (the old profile is kept). Radar grades how each ticket's work went once it ends, and `radar fit report` says how well the profiles predicted it.",
    );
    OPERATING.add(
      "**What each configuration can do.** `radar fit abilities [--kind code]` gives every configuration's ceiling (the difficulty it does 80% of the time) and horizon (the size it does 80% of the time) per kind, learned daily from how its work went and started from public benchmarks, each with its uncertainty and where it came from (\"prior: Epoch AI; 34 runs here\"). Lean on the p20 column, the cautious end: thin evidence shows as a wide ±. Read it when you set or suggest a role's list (`radar models route`); a ticket whose profile is above every ceiling on its role's list is work to plan or split first.",
    );
    OPERATING.add(
      "**You never pick a model; fit does.** For a ticket with a profile, Radar chooses among its role's configurations itself: it drops one the work can't use, then one whose chance of success at its cautious end (p20) is below the person's floor for the ticket's risk and checkability, then picks the cheapest expected run, cost plus the chance of a miss times what a miss costs, with a little chance left to every one that cleared so choices can be compared. Your levers are the profile (`--kind`, `--facets`, `--size`), the risk, and the role's list; don't put `--model` on a ticket unless the person asked for that model, since a ticket that names one is never chosen for. `radar fit routing` says whether it's on, in shadow (it only records what it would have picked) or off, and the floors; all three are the person's. `radar fit why <ticket>` explains a run: every candidate's fit and p20, the floor, each one's run cost and expected cost, the pick, its runner-up and its chance, and what would have run in shadow. `radar fit compare` says, from logged choices, whether fit's way would have done better than what ran.",
    );
    OPERATING.add(
      "**Work nothing clears is reduced or split, never run as it is.** With routing on, a ticket no configuration on its role's list clears doesn't start. Too difficult (above every ceiling): Radar files research when much is open, then a plan with `Files:`, the change, a `Test:` and what's out of scope, on the strongest configuration; the ticket waits on them, is rescored from the plan and routed again. Too big (past every horizon): a split, whose JSON chunks become child tickets with disjoint files running side by side and overlapping ones in order, and an integration check (the whole's tests and a fresh-eyes read of the combined work) before the whole is done. A chunk handing back `Found: …` lines adds them to the whole's notes and to the briefs of siblings not yet started. Stop rules end it: deeper than the person's depth (`radar fit limits`), a plan or chunk no easier than what it came from, the tree's ticket or token budget spent, a plan with no test twice, work already moved up after failing, or still beyond every model. Then the ticket waits in the backlog on a question (yours for depth, budget and progress; else the person's): `radar fit run <ticket> --why \"…\"` runs it as it is on the likeliest, or cancel it. `radar fit tree <ticket>` shows the tree, what it spent and why it stopped. In shadow you only hear what it would do.",
    );
  },
} satisfies Module;
