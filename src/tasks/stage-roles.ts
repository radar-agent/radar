// Which role runs a stage's work (docs/ARCHITECTURE.md, "Stages and workflows"). Chosen when the work runs, not when
// it's filed, so a change to who runs a stage reaches work already queued. In order:
//   1. the ticket's own role, for its own stage, when it names one other than the stage's default (naming the default
//      is the same as naming none);
//   2. a binding from STAGE_ROLES (the workflows module: the workflow a ticket's stream or repo follows);
//   3. for a round on Radar's own PR, the role that built it (its build stage, chosen the same way);
//   4. the stage's default role.
// Then, for a run about to start, a ROLE_ADVISORS answer may replace a role that didn't come from the ticket (the
// evals module: a challenger role in an experiment on the stage, or one a won experiment applied). Every choice must
// fit its stage: the role exists, and a read-only stage gets a read-only role. A script role (src/roles/roles.ts) runs
// once on work until it moves: after its run, unless a model has run since or the work moved (a push, a new head), the
// next choice runs (a workflow's next rule).
// A choice that doesn't fit is passed over, with why, and the next one is tried.
import type { Db } from "../data/db.ts";
import { pushedSince, roundHead } from "../data/queries/tasks.ts";
import * as prs from "../data/tables/prs.ts";
import type { TicketRow } from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import { isScriptRoute } from "../harness/routes.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import { loadRole } from "../roles/roles.ts";
import { defaultRole, STAGE, stageDef, stageOf } from "./stages.ts";
import { type Stream, streamOf } from "./streams.ts";

/** The ticket fields a choice reads. */
type T = Pick<TicketRow, "id" | "title" | "labels" | "repo" | "role"> & {
  stage?: string | null;
  base?: string | null;
  stream?: string | null;
};

/** What a binding or an advisor is asked: the stage, and the work it's for. */
export type RoleQuestion = {
  db: Db;
  stage: string;
  /** The ticket the work is for (a one-shot about no ticket: null). */
  ticket: T | null;
  repo: string | null;
  /** The ticket's stream (null: General, or no ticket). */
  stream: string | null;
};

/** A role for a stage, and where it comes from in a line ("billing workflow v3"). `workflow`: name@version, kept on the
 *  run so what's measured can be read per workflow. */
export type RoleBinding = { role: string; by: string; workflow?: string | null };

/** Bindings of a stage to a role for some work (src/lib/modules.ts). The first that answers, and fits, decides. */
export const STAGE_ROLES = point<{ id: string; bind: (q: RoleQuestion) => RoleBinding | null }>("stage-roles");

/** An advisor's answer for one run: the role to start it as instead, why, and what the advisor needs to find the run
 *  again (an experiment's arm), kept on the run's `role_advised` event. */
export type RoleAdvice = { role: string; note: string; tag?: Record<string, unknown> };

/** Modules that may start a run as another role (src/lib/modules.ts): a challenger in an experiment on the stage, or
 *  one an experiment won. Asked only where a run starts, never over a role the ticket names; `role` and `workflow` are
 *  what runs without them. The first advisor with an answer that fits decides. */
export const ROLE_ADVISORS = point<{
  id: string;
  advise: (q: RoleQuestion & { role: string; workflow: string | null }) => RoleAdvice | null;
}>("role-advisors");

export type RoleChoice = {
  role: string;
  /** The stage the work runs as (a build ticket with an open PR runs as a PR round). */
  stage: string;
  from: "ticket" | "binding" | "builder" | "stage" | "advisor";
  /** Where it comes from, in words: "the ticket's own", "billing workflow v3", "the role that built it", "the stage's". */
  why: string;
  workflow: string | null;
  advice: { by: string; note: string; tag?: Record<string, unknown> } | null;
  /** Choices passed over, and why. */
  skipped: string[];
};

/** The stage a ticket's next run is: a build ticket whose PR is open runs as a PR round; anything else, as filed. */
export function runStage(db: Db, t: { id: string; stage?: string | null; repo: string | null }): string {
  const own = stageOf(t);
  if (own !== STAGE.build) return own;
  return prs.find(db, { ticket: t.id, state: "OPEN" }) ? STAGE.prRound : own;
}

/** Whether `role`, a script, has had its go on the ticket: it ran there, no model has run on it since, and its work
 *  hasn't moved since the run ended (no push since, its PR's head the one the run left). The next choice gets the work
 *  instead, so a script that changed nothing is never chosen again for the same work, and scripts never take turns on
 *  work none of them moves. */
export function scriptSpent(db: Db, ticket: string | null | undefined, role: string): boolean {
  if (!ticket) return false;
  const runs = workers.list(db, { ticket }, { order: [["epoch", "desc"]] }).filter((w) => w.route);
  const i = runs.findIndex((w) => w.role === role && isScriptRoute(w.route));
  const run = runs[i];
  if (!run || runs.slice(0, i).some((w) => !isScriptRoute(w.route))) return false;
  if (pushedSince(db, ticket, run.ended_at ?? run.started_at)) return false;
  const head = roundHead(db, ticket, run.epoch);
  const now = prs.find(db, { ticket, state: "OPEN" })?.head_sha ?? null;
  return !(head && now && head !== now);
}

/** Why `role` can't run `stage` (it doesn't exist; the stage is read-only and it isn't; the stage doesn't commit and it
 *  does), or null. Without a home (showing a choice, not starting one), every role fits. */
export function unfit(home: Home | null, stage: string, role: string): string | null {
  if (!home) return null;
  try {
    const r = loadRole(home, role);
    const s = stageDef(stage);
    if (s?.readOnly && !r.readOnly) return `${role} isn't read-only, and ${stage} is`;
    if (s?.commits === false && r.commits) return `${role} commits, and ${stage} doesn't`;
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The role that runs `stage` for this work. `ticket`: the work it's for; `stage`: the stage when it isn't the
 *  ticket's next run (a gate reviewer on the ticket, a one-shot about no ticket); `repo` and `stream`: the work's, when
 *  there's no ticket to read them from (showing what a stream's work would run as); `advise`: ask ROLE_ADVISORS (only
 *  where a run starts). `home` checks each choice fits; without it (showing, not starting) every role fits. */
export function chooseRole(
  c: { db: Db; home: Home | null },
  o: { ticket?: T | null; stage?: string; repo?: string | null; stream?: string | null; advise?: boolean; streams?: Stream[] },
): RoleChoice {
  const t = o.ticket ?? null;
  const stage = o.stage ?? (t ? runStage(c.db, t) : STAGE.research);
  const repo = o.repo !== undefined ? o.repo : (t?.repo ?? null);
  const stream = o.stream !== undefined ? o.stream : t ? streamOf(c.db, t, o.streams).stream : null;
  const q: RoleQuestion = { db: c.db, stage, ticket: t, repo, stream };
  const skipped: string[] = [];
  const fits = (role: string, by: string) => {
    const why = scriptSpent(c.db, t?.id, role)
      ? `${role} is a script that ran on it with nothing changed since`
      : unfit(c.home, stage, role);
    if (why) skipped.push(`${by}: ${why}`);
    return !why;
  };
  const done = (role: string, from: RoleChoice["from"], why: string, workflow: string | null = null): RoleChoice => {
    const base: RoleChoice = { role, stage, from, why, workflow, advice: null, skipped };
    if (!o.advise || from === "ticket") return base;
    for (const a of ROLE_ADVISORS.list()) {
      let got: RoleAdvice | null = null;
      try {
        got = a.advise({ ...q, role, workflow });
      } catch {
        continue;
      }
      if (got?.role && got.role !== role && fits(got.role, `${a.id}'s advice`))
        return {
          ...base,
          role: got.role,
          from: "advisor",
          why: `${a.id}: ${got.note}`,
          advice: { by: a.id, note: got.note, ...(got.tag ? { tag: got.tag } : {}) },
        };
    }
    return base;
  };
  const own = t ? stageOf(t) : null;
  if (t?.role && stage === own && t.role !== defaultRole(own, t.repo) && fits(t.role, "the ticket's own role"))
    return done(t.role, "ticket", "the ticket's own");
  for (const b of STAGE_ROLES.list()) {
    let got: RoleBinding | null = null;
    try {
      got = b.bind(q);
    } catch {
      continue;
    }
    if (got?.role && fits(got.role, got.by)) return done(got.role, "binding", got.by, got.workflow ?? null);
  }
  if (t && stage === STAGE.prRound && own === STAGE.build) {
    const built = chooseRole(c, { ticket: t, stage: STAGE.build, repo, streams: o.streams });
    skipped.push(...built.skipped);
    if (fits(built.role, "the role that built it"))
      return done(built.role, "builder", `the role that built it (${built.why})`, built.workflow);
  }
  return done(defaultRole(stage, repo), "stage", "the stage's");
}

/** The role a ticket's next run would start as, for showing: no advisors asked, nothing checked against roles.
 *  `stream`: the ticket's, when the caller has already resolved it. */
export const roleShown = (db: Db, t: T, streams?: Stream[], stream?: string | null): string =>
  chooseRole({ db, home: null }, { ticket: t, streams, ...(stream !== undefined ? { stream } : {}) }).role;
