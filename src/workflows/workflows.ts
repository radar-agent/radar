// Workflows: which role runs each stage of the work, for a stream or a repo (docs/ARCHITECTURE.md, "Stages and
// workflows"). A workflow names the streams and repos it's for (none: everything) and, per stage, rules tried in
// order: a role, and optionally when it applies (a state the work is in, a failing check's name, a label, the title). The first rule that
// matches decides. Where several workflows apply, the most specific goes first (streams and repos named, then streams,
// then repos, then neither); one with no rule for a stage, or none that matches, leaves it to the next, and with none
// left the stage runs its own role. Every change is a new version, kept with who made it and why, so any can be put
// back. The lead changes them (with full autonomy that's its to decide), the person too; a locked one only the person.
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as prsTable from "../data/tables/prs.ts";
import * as reposTable from "../data/tables/repos.ts";
import * as streamsTable from "../data/tables/streams.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { prStatus } from "../prs/prs.ts";
import { labelsOf, stageStates, statesOf } from "../prs/work-types.ts";
import { type RoleBinding, type RoleQuestion, scriptSpent, unfit } from "../tasks/stage-roles.ts";
import { allStages, stageDef } from "../tasks/stages.ts";
import { GENERAL } from "../tasks/streams.ts";
import { isLead } from "../tasks/tickets.ts";
import * as versions from "./data/workflow-versions.ts";
import {
  get as getRow,
  insert,
  type Loop,
  list as listRows,
  patch,
  type Rule,
  remove,
  type When,
  type WorkflowRow,
} from "./data/workflows.ts";

export type Workflow = WorkflowRow;
export type { Loop, Rule, When };

export class WorkflowError extends Error {
  override name = "WorkflowError";
}

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** What a change may set. `stages` replaces the rules of each stage it names; `clear` drops stages' rules. */
export type WorkflowInput = {
  title?: string;
  about?: string;
  streams?: string[];
  repos?: string[];
  stages?: Record<string, Rule[]>;
  clear?: string[];
  off?: boolean;
  /** The development loop's switch and workflow for its streams and repos; a field set to null goes back to unset. */
  loop?: { mode?: Loop["mode"] | null; development?: string | null };
};

/** The parts of a workflow a version keeps. */
type Body = Pick<Workflow, "title" | "about" | "streams" | "repos" | "stages" | "off"> & { loop?: Loop };
const bodyOf = (w: Body): Body => ({
  title: w.title,
  about: w.about,
  streams: w.streams,
  repos: w.repos,
  stages: w.stages,
  off: w.off,
  loop: w.loop ?? {},
});

export const getWorkflow = (db: Db, name: string): Workflow | null => getRow(db, name) ?? null;
export const listWorkflows = (db: Db): Workflow[] => listRows(db);

/** Why `actor` may not change workflow `w` (or create one, when `w` is null), or null. */
export function mayChange(actor: Actor, w: Workflow | null): string | null {
  if (isPerson(actor)) return null;
  if (w?.locked) return `${w.name} is locked: only the person changes it (they unlock it with radar workflow unlock ${w.name})`;
  if (isLead(actor)) return null;
  return "workflows are the lead's and the person's to change: say what you'd change, and why, in your handoff";
}

/** A rule in words: `fixer when checks ~ Codegen`. */
export function ruleText(r: Rule): string {
  const w = r.when;
  if (!w) return r.role;
  const parts = [
    w.state?.length ? `in state ${w.state.join(" or ")}` : "",
    w.checks ? `a failing check ~ /${w.checks}/` : "",
    w.labels?.length ? `labelled ${w.labels.join(" or ")}` : "",
    w.title ? `title ~ /${w.title}/` : "",
  ].filter(Boolean);
  return `${r.role} when ${parts.join(" and ")}`;
}

const conditional = (r: Rule) => Boolean(r.when && (r.when.checks || r.when.labels?.length || r.when.title || r.when.state?.length));

/** What's wrong with a workflow, or nothing: its stages exist, each role exists and fits its stage, each regex
 *  compiles, each state is one the stage's work can be in, an unconditional rule comes last, and its streams and repos
 *  exist. */
export function problems(db: Db, home: Home, w: Body): string[] {
  const out: string[] = [];
  const known = new Set(allStages().map((s) => s.id));
  for (const [stage, rules] of Object.entries(w.stages)) {
    if (!known.has(stage)) {
      out.push(`no stage ${stage} (${[...known].join(", ")})`);
      continue;
    }
    if (!rules.length) out.push(`${stage} has no rules: clear it instead`);
    rules.forEach((r, i) => {
      if (!r.role) out.push(`${stage}: a rule with no role`);
      else {
        const why = unfit(home, stage, r.role);
        if (why) out.push(`${stage}: ${why}`);
      }
      for (const re of [r.when?.checks, r.when?.title])
        if (re)
          try {
            new RegExp(re, "i");
          } catch (e) {
            out.push(`${stage}: /${re}/ isn't a regex (${(e as Error).message})`);
          }
      const states = stageStates(stage).map((x) => x.id);
      for (const st of r.when?.state ?? [])
        if (!states.includes(st)) out.push(`${stage}: its work is never in state ${st} (it can be ${states.join(", ")})`);
      if (!conditional(r) && i < rules.length - 1) out.push(`${stage}: ${r.role} applies always, so the rules after it never would`);
    });
  }
  if (w.loop?.development !== undefined && !/^[a-z][a-z0-9-]{0,39}$/.test(w.loop.development))
    out.push(`the development workflow ${w.loop.development} isn't a workflow's name (radar flow)`);
  for (const s of w.streams) if (s !== GENERAL && !streamsTable.exists(db, { name: s })) out.push(`no stream ${s} (radar stream)`);
  for (const r of w.repos) if (!reposTable.exists(db, { name: r })) out.push(`no repo ${r} (radar repo list)`);
  return out;
}

/** Creates a workflow or changes one, as a new version. Refused when `actor` may not, when nothing changes, or when
 *  the result has problems. */
export function setWorkflow(db: Db, home: Home, actor: Actor, name: string, input: WorkflowInput, why: string): Workflow {
  if (!NAME.test(name)) throw new WorkflowError("a workflow's name is lowercase letters, digits and dashes, up to 32");
  if (!why.trim()) throw new WorkflowError('say why (--why "…"): its history keeps it, and the next change reads it');
  const was = getWorkflow(db, name);
  const refused = mayChange(actor, was);
  if (refused) throw new WorkflowError(refused);
  // Clearing comes before the new rules, so `--clear <stage> --stage <stage>=…` replaces a stage's rules, never drops them.
  const stages = { ...(was?.stages ?? {}) };
  for (const s of input.clear ?? []) {
    if (!stages[s]) throw new WorkflowError(`${name} has no rules for ${s} to clear`);
    delete stages[s];
  }
  Object.assign(stages, input.stages ?? {});
  const body: Body = {
    title: input.title?.trim() || was?.title || name,
    about: input.about !== undefined ? input.about.trim() : (was?.about ?? ""),
    streams: input.streams ?? was?.streams ?? [],
    repos: input.repos ?? was?.repos ?? [],
    stages,
    off: input.off !== undefined ? (input.off ? 1 : 0) : (was?.off ?? 0),
    loop: loopOf(was?.loop ?? {}, input.loop),
  };
  if (was && JSON.stringify(bodyOf(was)) === JSON.stringify(body)) throw new WorkflowError(`that's ${name} as it is already`);
  const bad = problems(db, home, body);
  if (bad.length) throw new WorkflowError(`${name} not saved: ${bad.join("; ")}`);
  return write(db, actor, name, body, why.trim(), was);
}

/** The loop's switch after a change: each field given replaces it, null drops it. */
function loopOf(was: Loop, change: WorkflowInput["loop"]): Loop {
  const out: Loop = { ...was };
  for (const k of ["mode", "development"] as const) {
    const v = change?.[k];
    if (v === undefined) continue;
    if (v === null) delete out[k];
    else (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** The development loop's switch for this work: the most specific workflow that sets each of its fields. */
export function loopChoiceFor(
  db: Db,
  q: { stream: string | null; repo: string | null },
): { mode?: Loop["mode"]; workflow?: string; by?: string } | null {
  const ws = workflowsFor(db, q);
  const m = ws.find((w) => w.loop?.mode);
  const d = ws.find((w) => w.loop?.development);
  if (!m && !d) return null;
  return {
    ...(m?.loop.mode ? { mode: m.loop.mode, by: `workflow ${m.name}` } : {}),
    ...(d?.loop.development ? { workflow: d.loop.development } : {}),
  };
}

function write(db: Db, actor: Actor, name: string, body: Body, why: string, was: Workflow | null): Workflow {
  const now = nowMs();
  return tx(db, () => {
    const version = Math.max(was?.version ?? 0, versions.latest(db, name)) + 1;
    if (was) patch(db, name, { ...body, version, updated_by: actor, updated_at: now });
    else insert(db, { name, version, ...body, created_by: actor, created_at: now, updated_by: actor, updated_at: now });
    versions.insert(db, { name, version, body: JSON.stringify(body), by: actor, at: now, why });
    event(db, actor, "workflow_changed", null, { name, version, why, ...(was ? {} : { created: true }) });
    return getWorkflow(db, name) as Workflow;
  });
}

/** Removes a workflow: its stages go back to whatever else applies. Its versions stay, so it can be restored. */
export function removeWorkflow(db: Db, actor: Actor, name: string, why: string): Workflow {
  const w = getWorkflow(db, name);
  if (!w) throw new WorkflowError(`no workflow ${name} (radar workflow list)`);
  const refused = mayChange(actor, w);
  if (refused) throw new WorkflowError(refused);
  if (!why.trim()) throw new WorkflowError('say why (--why "…")');
  return tx(db, () => {
    remove(db, name);
    event(db, actor, "workflow_removed", null, { name, version: w.version, why: why.trim() });
    return w;
  });
}

/** Puts a workflow back as it was at `version`, as a new version. One that was removed comes back. */
export function restoreWorkflow(db: Db, home: Home, actor: Actor, name: string, version: number, why: string): Workflow {
  const v = versions.get(db, name, version);
  if (!v) throw new WorkflowError(`${name} has no version ${version} (radar workflow history ${name})`);
  const was = getWorkflow(db, name);
  const refused = mayChange(actor, was);
  if (refused) throw new WorkflowError(refused);
  if (!why.trim()) throw new WorkflowError('say why (--why "…")');
  const body = JSON.parse(v.body) as Body;
  const bad = problems(db, home, body);
  if (bad.length) throw new WorkflowError(`version ${version} can't come back as it was: ${bad.join("; ")}`);
  return write(db, actor, name, body, `${why.trim()} (restores version ${version})`, was);
}

/** Locks or unlocks a workflow: the person's alone. */
export function setLocked(db: Db, actor: Actor, name: string, locked: boolean): Workflow {
  if (!isPerson(actor)) throw new WorkflowError("locking a workflow is the person's: tell them what you'd lock, and why");
  const w = getWorkflow(db, name);
  if (!w) throw new WorkflowError(`no workflow ${name} (radar workflow list)`);
  patch(db, name, { locked: locked ? 1 : 0, updated_by: actor, updated_at: nowMs() });
  event(db, actor, locked ? "workflow_locked" : "workflow_unlocked", null, { name });
  return getWorkflow(db, name) as Workflow;
}

export const versionsOf = (db: Db, name: string) => versions.of(db, name);

/** Whether `w` is for this work: switched on, and its streams and repos (where it names any) include the work's. */
export function appliesTo(w: Workflow, q: { stream: string | null; repo: string | null }): boolean {
  if (w.off) return false;
  if (w.streams.length && !w.streams.includes(q.stream ?? GENERAL)) return false;
  if (w.repos.length && !(q.repo && w.repos.includes(q.repo))) return false;
  return true;
}

/** How specific a workflow is: streams and repos named, then streams, then repos, then neither. */
const specificity = (w: Workflow) => (w.streams.length ? 2 : 0) + (w.repos.length ? 1 : 0);

/** The workflows that apply to this work, most specific first (then by name). */
export function workflowsFor(db: Db, q: { stream: string | null; repo: string | null }): Workflow[] {
  return listWorkflows(db)
    .filter((w) => appliesTo(w, q))
    .sort((a, b) => specificity(b) - specificity(a) || a.name.localeCompare(b.name));
}

/** The names of the checks failing on the PR the work is about: its own PR's latest read. */
function failingChecks(db: Db, q: RoleQuestion): string[] {
  const t = q.ticket;
  if (!t) return [];
  const label = t.labels.find((l) => l.startsWith("pr:"))?.slice(3);
  const row = prsTable.find(db, { ticket: t.id }) ?? (label ? prsTable.get(db, label) : undefined);
  const s = row ? prStatus(row) : null;
  if (!s) return [];
  return [...s.items, ...(s.unworked ?? [])].filter((i) => i.kind === "check").map((i) => (i.fp ?? i.key).replace(/^check:/, ""));
}

/** Whether a rule's conditions hold for this work. */
export function matches(db: Db, r: Rule, q: RoleQuestion): boolean {
  const w = r.when;
  if (!w) return true;
  const t = q.ticket;
  if (w.state?.length) {
    const now = t ? statesOf(db, t.id) : [];
    if (!w.state.some((st) => now.includes(st))) return false;
  }
  if (w.labels?.length) {
    const now = t ? labelsOf(db, t) : [];
    if (!w.labels.some((l) => now.includes(l))) return false;
  }
  if (w.title && !(t && new RegExp(w.title, "i").test(t.title))) return false;
  if (w.checks) {
    const re = new RegExp(w.checks, "i");
    if (!failingChecks(db, q).some((c) => re.test(c))) return false;
  }
  return true;
}

/** The binding the workflows give this stage of this work (STAGE_ROLES), or null. */
export function bindStage(q: RoleQuestion): RoleBinding | null {
  if (!stageDef(q.stage)) return null;
  for (const w of workflowsFor(q.db, q)) {
    for (const r of w.stages[q.stage] ?? []) {
      let hit = false;
      try {
        hit = matches(q.db, r, q);
      } catch {
        continue;
      }
      // A script that had its go on the work, with nothing changed since, gives way to the next rule
      // (src/tasks/stage-roles.ts).
      if (hit && !scriptSpent(q.db, q.ticket?.id, r.role))
        return {
          role: r.role,
          by: `${w.name} workflow v${w.version}${r.when ? ` (${ruleText(r)})` : ""}`,
          workflow: `${w.name}@${w.version}`,
        };
    }
  }
  return null;
}
