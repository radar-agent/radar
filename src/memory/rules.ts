// Rules: how you like things done, as Radar has learned it. This is what turns "learns from you" into something you can
// see, edit and veto, and what keeps a passing remark from becoming law.
//
//   status   candidate -> proposed -> accepted -> retired   (retired from anywhere; proposed -> candidate on reject)
//   source   explicit_ruling  you said it as a standing rule (and confirmed the scope): may start accepted
//            repeated_edit    mined from your edits by the sleep pass
//            single_remark    something you said once: context, never more than a candidate on its own
//            inferred         Radar's reading of a pattern
//            imported         brought in from an older system (keeps its original standing)
//   Only a human may accept a rule. A candidate becomes proposed once it has enough independent evidence
//   (promoteReady); you accept or retire proposed rules in the digest.
//   scope    global | project:<x> | repo:<x> | voice:<x> | path:<glob>. The narrowest matching scope wins.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as rules from "../data/tables/rules.ts";
import * as searchDocs from "../data/tables/search.ts";
import { newId } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { isRef, MemoryError } from "./notes.ts";
import { index } from "./search.ts";

export const RULE_STATUSES = ["candidate", "proposed", "accepted", "retired"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export const RULE_SOURCES = ["explicit_ruling", "repeated_edit", "single_remark", "inferred", "imported"] as const;
export const STRENGTHS = ["must", "prefer", "avoid"] as const;
export const RULE_KINDS = ["ruling", "preference", "habit"] as const;

export type Rule = {
  id: string;
  statement: string;
  domain: string;
  scope: string;
  strength: (typeof STRENGTHS)[number];
  kind: (typeof RULE_KINDS)[number];
  status: RuleStatus;
  source: (typeof RULE_SOURCES)[number];
  evidence: string[];
  counter_evidence: string[];
  applied_count: number;
  overridden_count: number;
  last_applied: number | null;
  superseded_by: string | null;
  journal: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
};

const isHuman = (actor: Actor) => actor.startsWith("human:");
/** The person themselves, not through an agent's session: in a terminal, or in the web UI. Radar's (`human:<you> via
 *  lead`) records a ruling the person states in conversation, but promoting an existing rule (one learned from findings,
 *  or proposed by an agent) to accepted is the person's own act: an agent misled by what it read could otherwise turn
 *  that into a standing instruction for every agent. */
const isPersonDirectly = (actor: Actor) => isHuman(actor) && (!actor.includes(" via ") || actor.endsWith(" via ui"));
/** How many independent pieces of evidence move a candidate to proposed. */
export const PROMOTE_AT = 3;

const TRANSITIONS: Record<RuleStatus, RuleStatus[]> = {
  candidate: ["proposed", "retired"],
  proposed: ["accepted", "candidate", "retired"],
  accepted: ["retired"],
  retired: ["candidate"],
};

export function validScope(scope: string): boolean {
  return scope === "global" || /^(project|repo|voice|path):.+$/.test(scope);
}

export function getRule(db: Db, id: string): Rule | null {
  return rules.get(db, id) ?? null;
}

export function listRules(db: Db, o: { status?: RuleStatus[]; domain?: string; scope?: string } = {}): Rule[] {
  return rules.list(
    db,
    { status: o.status?.length ? o.status : undefined, domain: o.domain || undefined, scope: o.scope || undefined },
    {
      order: [
        ["status", "asc"],
        ["domain", "asc"],
        ["created_at", "asc"],
      ],
    },
  );
}

export type NewRule = {
  statement: string;
  domain: string;
  scope?: string;
  strength?: Rule["strength"];
  kind?: Rule["kind"];
  status?: RuleStatus;
  source: Rule["source"];
  evidence?: string[];
  journal?: string | null;
  id?: string;
};

export function createRule(db: Db, actor: Actor, r: NewRule): Rule {
  if (!r.statement?.trim()) throw new MemoryError("a rule needs a statement");
  if (!/^[a-z][a-z0-9_-]*$/.test(r.domain)) throw new MemoryError(`domain ${r.domain}: a lower-case word (code, comms, docs, process…)`);
  const scope = r.scope ?? "global";
  if (!validScope(scope)) throw new MemoryError(`scope ${scope}: global, project:<x>, repo:<x>, voice:<x> or path:<glob>`);
  if (!RULE_SOURCES.includes(r.source)) throw new MemoryError(`source is one of ${RULE_SOURCES.join(", ")}`);
  if (r.strength && !STRENGTHS.includes(r.strength)) throw new MemoryError(`strength is ${STRENGTHS.join(", ")}`);
  for (const e of r.evidence ?? []) if (!isRef(e)) throw new MemoryError(`${e} isn't a ref (kind:id)`);
  // What you rule on can start accepted; nothing an agent infers can.
  const status = r.status ?? (r.source === "explicit_ruling" && isHuman(actor) ? "accepted" : "candidate");
  if (status === "accepted" && !isHuman(actor) && r.source !== "imported")
    throw new MemoryError("only a person can accept a rule; agents propose (status candidate)");
  if (status === "accepted" && r.source === "single_remark")
    throw new MemoryError("a single remark isn't a rule; confirm it as a ruling (source explicit_ruling) or let evidence build");
  return tx(db, () => {
    const id = r.id ?? newId("ru", (x) => Boolean(getRule(db, x)));
    const now = nowMs();
    rules.insert(db, {
      id,
      statement: r.statement.trim(),
      domain: r.domain,
      scope,
      strength: r.strength ?? "prefer",
      kind: r.kind ?? (r.source === "explicit_ruling" ? "ruling" : "preference"),
      status,
      source: r.source,
      evidence: r.evidence ?? [],
      journal: r.journal ?? null,
      created_by: actor,
      created_at: now,
      updated_at: now,
    });
    const rule = getRule(db, id) as Rule;
    index(db, "rule", `rule:${id}`, rule.statement, `${rule.domain} ${rule.scope} ${rule.status}`);
    event(db, actor, "rule_created", null, { rule: id, status, source: r.source, scope });
    return rule;
  });
}

const PATCHABLE = ["statement", "domain", "scope", "strength", "kind", "status", "evidence", "counter_evidence", "journal"] as const;
export type RulePatch = Partial<Pick<Rule, (typeof PATCHABLE)[number]>>;

export function patchRule(db: Db, actor: Actor, id: string, p: RulePatch): Rule {
  return tx(db, () => {
    const old = getRule(db, id);
    if (!old) throw new MemoryError(`no rule ${id}`);
    for (const k of Object.keys(p)) if (!PATCHABLE.includes(k as never)) throw new MemoryError(`can't change rule field ${k}`);
    if (p.status && p.status !== old.status) {
      if (!TRANSITIONS[old.status].includes(p.status))
        throw new MemoryError(`a ${old.status} rule can go to ${TRANSITIONS[old.status].join(", ")}, not ${p.status}`);
      if (p.status === "accepted" && !isPersonDirectly(actor))
        throw new MemoryError(
          "only the person accepts a rule, in the inbox or with radar patch rule: ask them (radar ask), with the rule as the question",
        );
    }
    if (p.scope && !validScope(p.scope)) throw new MemoryError(`bad scope ${p.scope}`);
    if (p.strength && !STRENGTHS.includes(p.strength)) throw new MemoryError(`strength is ${STRENGTHS.join(", ")}`);
    const next = { ...old, ...p };
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of PATCHABLE) if (JSON.stringify(old[k]) !== JSON.stringify(next[k])) changes[k] = [old[k], next[k]];
    if (!Object.keys(changes).length) return old;
    rules.patch(db, id, {
      statement: next.statement,
      domain: next.domain,
      scope: next.scope,
      strength: next.strength,
      kind: next.kind,
      status: next.status,
      evidence: next.evidence,
      counter_evidence: next.counter_evidence,
      journal: next.journal,
      updated_at: nowMs(),
    });
    const rule = getRule(db, id) as Rule;
    index(db, "rule", `rule:${id}`, rule.statement, `${rule.domain} ${rule.scope} ${rule.status}`);
    event(db, actor, "rule_updated", null, { rule: id, changes });
    return rule;
  });
}

export function deleteRule(db: Db, actor: Actor, id: string): Rule {
  return tx(db, () => {
    const r = getRule(db, id);
    if (!r) throw new MemoryError(`no rule ${id}`);
    if (r.status === "accepted") throw new MemoryError(`${id} is accepted: retire it instead, so its history keeps meaning`);
    rules.remove(db, id);
    searchDocs.removeWhere(db, { kind: "rule", ref: `rule:${id}` });
    event(db, actor, "rule_deleted", null, { rule: r });
    return r;
  });
}

/** Adds evidence (or counter-evidence) to a rule, deduplicated. */
export function addEvidence(db: Db, actor: Actor, id: string, refs: string[], counter = false): Rule {
  const r = getRule(db, id);
  if (!r) throw new MemoryError(`no rule ${id}`);
  const key = counter ? "counter_evidence" : "evidence";
  const merged = [...new Set([...r[key], ...refs])];
  return patchRule(db, actor, id, { [key]: merged } as RulePatch);
}

/** Independent evidence: refs from different contexts count once each (two edits on one ticket are one signal). */
export function independentEvidence(refs: string[]): number {
  return new Set(refs.map((r) => r.replace(/#.*$/, ""))).size;
}

/** Candidates with enough independent evidence to put in front of you. */
export function promoteReady(db: Db): Rule[] {
  return listRules(db, { status: ["candidate"] }).filter(
    (r) => independentEvidence(r.evidence) >= PROMOTE_AT && r.counter_evidence.length < r.evidence.length,
  );
}

/** How specific a scope is: path > repo/voice/project > global. */
export function scopeRank(scope: string): number {
  if (scope.startsWith("path:")) return 3;
  if (/^(repo|voice|project):/.test(scope)) return 2;
  return 1;
}

/** Accepted rules that apply to a task: in one of `domains`, scoped globally or to one of `scopes` (e.g. repo:web,
 * voice:radar). Narrowest scope first, then must before prefer before avoid. */
export function rulesInScope(db: Db, domains: string[], scopes: string[]): Rule[] {
  const want = new Set(["global", ...scopes]);
  const order = { must: 0, prefer: 1, avoid: 2 } as const;
  return listRules(db, { status: ["accepted"] })
    .filter(
      (r) =>
        domains.includes(r.domain) && (want.has(r.scope) || (r.scope.startsWith("path:") && scopes.some((s) => s.startsWith("path:")))),
    )
    .sort((a, b) => scopeRank(b.scope) - scopeRank(a.scope) || order[a.strength] - order[b.strength]);
}

/** Records that these rules were put in front of a worker. */
export function markApplied(db: Db, ids: string[]): void {
  const now = nowMs();
  for (const id of ids) rules.markApplied(db, id, now);
}
