// The gate (docs/ARCHITECTURE.md, "The development loop"): one independent review of a worker's code before the person
// sees it, in the worker's own process while it still holds the checkout.
//
//   1. Once per head commit: a head already reviewed is never reviewed again.
//   2. What goes out: the diff from where the work sits (its stack base), or with gateScope since-last-pass from the last
//      reviewed head still in the branch (with that review's findings), minus what the path policy keeps home
//      (lockfiles, vendored and generated files), after the secret scan. A secret stops the run; nothing is sent.
//   3. Blind review: two different models, each without the other (reviewTwice).
//   4. Every finding verified against the code (the verifier role: one tier cheaper, except at full risk).
//   5. Severity: blocking = verified (confirmed) and about correctness or security; everything else is advisory, goes
//      in the handoff, and never starts a round (good enough ships).
//   6. Rounds: blocking findings send the work back, sorted first (fix, refute, file), with the class fixed and every
//      outcome recorded. One round, a second for verified correctness or security, never a third: a blocked third
//      review, or a blocking finding back in a place a round claimed to fix, is a step-back instead.
//   7. Memory across rounds: reviewers get the whole brief and every earlier finding with what was decided about it
//      and why. A finding that comes back where one was filed elsewhere, or marked a duplicate, stops blocking only
//      when the verifier says it's the same claim; anything else blocks, shown beside the earlier decision.

import { type Actor, type Db, event } from "../data/db.ts";
import { decidedFindingRows, findingLedger, openFindingRows } from "../data/queries/review.ts";
import * as findings from "../data/tables/findings.ts";
import * as reviewRuns from "../data/tables/review-runs.ts";
import { isAgentDown } from "../harness/down.ts";
import { heldWhy, runRole } from "../harness/index.ts";
import { routeForWork } from "../harness/pick.ts";
import { installed } from "../harness/registry.ts";
import { type Route, routesFor, routeText } from "../harness/routes.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { newId } from "../lib/ids.ts";
import type { Logger } from "../lib/log.ts";
import { exposed, redact } from "../lib/redact.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import type { Repo } from "../pool/repos.ts";
import { stackBase } from "../prs/prs.ts";
import { loadRole } from "../roles/roles.ts";
import { decide, type GraphAt, LOOP_DEFAULTS, type LoopLimits } from "../tasks/loop.ts";
import { riskOf } from "../tasks/risk.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { STAGE } from "../tasks/stages.ts";
import { noteFromRadar } from "../tasks/story-notes.ts";
import { createTicket, type Ticket } from "../tasks/tickets.ts";
import { learnFromFindings } from "./learn.ts";
import { type Raw, REVIEW, VERDICT } from "./replies.ts";

export type { Raw } from "./replies.ts";

import { scanDiff } from "./secrets.ts";

export type GateCtx = { db: Db; home: Home; cfg: Config; log: Logger };
export type Finding = Raw & { id: string; source: string; verdict: string; reason: string; blocking: boolean; fingerprint: string };
export type GateResult =
  /** `again`: the head had passed already (a round that changed nothing), so nothing was reviewed. */
  | { status: "pass"; head: string; blocking: Finding[]; advisory: Finding[]; reviewers: string[]; again?: true }
  | { status: "blocked"; head: string; round: number; blocking: Finding[]; advisory: Finding[]; reviewers: string[] }
  | { status: "stepback"; head: string; why: string; ticket: string; blocking: Finding[] }
  | { status: "secret"; head: string; hits: string[] }
  | { status: "skipped"; head: string; why: string }
  /** Nothing passed, and the head isn't recorded as reviewed, so a later hand-back reviews it. `waits`: no reviewer
   *  could run (each held, switched off or failing), so it waits for one. */
  | { status: "unreviewed"; head: string; why: string; waits?: true };

/** How long one review and one verification may take. The gate is synchronous, so a worker extends its lease past
 *  each step before it starts (the loop's review node, src/conductor/steps.ts). */
export const REVIEW_TIMEOUT_MS = LOOP_DEFAULTS.gate.reviewMinutes * 60_000;
export const VERIFY_TIMEOUT_MS = LOOP_DEFAULTS.gate.verifyMinutes * 60_000;

export type GateLimits = LoopLimits<"gate">;

/** The gate's limits the person's settings change from LOOP_DEFAULTS (gateScope). */
export const gateSet = (cfg: Pick<Config, "gateScope">): Partial<GateLimits> =>
  cfg.gateScope !== "branch" ? { scope: cfg.gateScope } : {};

/** The gate's limits as a review runs with them: today's, the settings', then a workflow node's own. */
export const gateLimits = (cfg: Pick<Config, "gateScope">, graph?: Pick<GraphAt, "params">): GateLimits => ({
  ...LOOP_DEFAULTS.gate,
  ...gateSet(cfg),
  ...((graph?.params ?? {}) as Partial<GateLimits>),
});

/** A review run by a workflow's node: its params and where it is, so the step-back decision is the node's. */
export type GateOpts = { graph?: GraphAt };

/** An earlier round's finding and what was decided about it. */
export type Decided = {
  id: string;
  file: string;
  line: number | null;
  kind: string;
  summary: string;
  outcome: string;
  why: string;
  fingerprint: string;
};

/** Who reviews and who verifies: real models in production, fakes in tests. */
export type Reviewers = {
  /** `since`: the last review this one follows on from, when it reads only what changed since then (gateScope). */
  review: (o: { cwd: string; diff: string; intent: string; decided: Decided[]; since?: Since }) => { source: string; findings: Raw[] }[];
  /** `earlier`: a decided finding at the same place; `same` in the answer says whether this one makes the same claim. */
  verify: (o: { cwd: string; diff: string; finding: Raw; full: boolean; earlier?: Decided }) => {
    verdict: string;
    reason: string;
    same?: boolean;
  };
};

/** The last review a review follows on from (gateScope since-last-pass): its head, and the findings it made. */
export type Since = { head: string; findings: { file: string; line: number | null; kind: string; summary: string; verdict: string }[] };

/** Where this review starts reading: the last reviewed head when the person's gateScope is since-last-pass and that head
 *  is still in the branch (a rebase leaves it out, and the whole change is read again); null for the whole change. */
export function lastPass(c: GateCtx, t: Ticket, cwd: string, head: string, scope = c.cfg.gateScope): Since | null {
  if (scope !== "since-last-pass") return null;
  const last = reviewRuns
    .list(c.db, { ticket: t.id })
    .filter((r) => (r.status === "pass" || r.status === "blocked") && r.head !== head)
    .sort((a, b) => b.at - a.at)
    .find((r) => git(cwd, "merge-base", "--is-ancestor", r.head, head).ok);
  if (!last) return null;
  const found = findings
    .list(c.db, { ticket: t.id, head: last.head })
    .filter((f) => f.verdict !== "rejected")
    .map((f) => ({ file: f.path, line: f.line, kind: f.kind, summary: f.summary, verdict: f.verdict }));
  return { head: last.head, findings: found };
}

/** What reviewers read about the last review when they read only what changed since it. */
export function sinceText(s: Since): string {
  return [
    `This change was reviewed at ${s.head.slice(0, 10)}, and the diff below is only what changed since then. Check that each of that review's findings below was dealt with, and review the new code as you would any change; don't review code the diff doesn't touch.`,
    ...(s.findings.length
      ? s.findings.map((f) => `- ${f.file}:${f.line ?? ""} (${f.kind}, ${f.verdict}) ${f.summary}`)
      : ["That review found nothing."]),
  ].join("\n");
}

/** Outcomes that put a finding's defect somewhere other than this change: when it comes back, it needn't block. */
const ELSEWHERE = new Set(["filed", "duplicate"]);
/** How much of the brief reviewers get: enough for any brief a person or the lead writes. */
const INTENT_CHARS = 20_000;

/** The ticket's earlier findings that have an outcome, oldest first. */
export function decidedFindings(db: Db, ticket: string): Decided[] {
  return decidedFindingRows(db, ticket).map((r) => ({
    id: r.id,
    file: r.path,
    line: r.line,
    kind: r.kind,
    summary: r.summary,
    outcome: r.outcome,
    why: r.outcome_why ?? "",
    fingerprint: r.fingerprint,
  }));
}

/** The earlier decisions, as reviewers read them. */
export function decidedText(decided: Decided[]): string {
  if (!decided.length) return "";
  return [
    "Earlier review rounds raised these findings, and the worker decided each one (fixed, refuted with evidence, filed as its own ticket, or a duplicate). Don't raise one again unless you can show the decision is wrong; if you do, say why in its evidence.",
    ...decided.map(
      (d) => `- ${d.id} ${d.file}:${d.line ?? ""} (${d.kind}) ${d.summary} → ${d.outcome}${d.why ? `: ${d.why.slice(0, 300)}` : ""}`,
    ),
  ].join("\n");
}

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "uv.lock",
  "poetry.lock",
  "Gemfile.lock",
  "composer.lock",
  "go.sum",
]);
const VENDORED = new Set(["node_modules", "vendor", "third_party", "third-party", "bower_components"]);
const GENERATED_DIRS = new Set(["dist", "build", "out", "coverage", "__generated__", "generated", ".next"]);
const GENERATED_FILE = /\.(min\.(js|css)|map|snap|pb\.go|pb\.ts|g\.dart)$|[._-]generated\.|_pb2\.py$/;

/** Why a changed file stays out of the review, or null. */
export function excluded(path: string): string | null {
  const parts = path.split("/");
  const name = parts.at(-1) ?? path;
  if (LOCKFILES.has(name) || name.endsWith(".lock")) return "lockfile";
  if (/(^|\/)\.env(\.|$)|secrets?\.(json|ya?ml)$|\.pem$|\.key$/.test(path)) return "credentials";
  if (parts.slice(0, -1).some((p) => VENDORED.has(p))) return "vendored";
  if (parts.slice(0, -1).some((p, i) => GENERATED_DIRS.has(p) && !parts.slice(0, i).includes("src")) || GENERATED_FILE.test(name))
    return "generated";
  return null;
}

/** The same finding again: the file, a 20-line band, and its kind. */
export const fingerprintOf = (f: Pick<Raw, "file" | "line" | "kind">) => `${f.file}:${Math.floor((f.line || 0) / 20)}:${f.kind}`;

const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args], { timeoutMs: 120_000 });

/** Where a ticket's work starts in `cwd`: the merge base with its base branch (or the PR below it, for a stack). */
export function workBase(cwd: string, repo: Pick<Repo, "fetch_remote" | "base">, t: Pick<Ticket, "branch" | "base">): string {
  const baseName = stackBase(cwd, repo.fetch_remote, t.branch ?? "HEAD", t.base ?? repo.base)?.base ?? t.base ?? repo.base;
  // The remote's copy of the base, unless there's none (a repo with no remote) or the local branch has all of it and
  // more (a trunk work lands on locally).
  const remoteRef = `${repo.fetch_remote}/${baseName}`;
  const has = (ref: string) => git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).ok;
  const localAhead =
    has(`refs/heads/${baseName}`) && (!has(remoteRef) || git(cwd, "merge-base", "--is-ancestor", remoteRef, `refs/heads/${baseName}`).ok);
  const baseRef = localAhead ? `refs/heads/${baseName}` : remoteRef;
  return git(cwd, "merge-base", baseRef, "HEAD").stdout.trim() || baseRef;
}

/** Whether a line is already in a file on the repo's default branch (the remote's copy when there is one): a line a
 *  merge of it brings in isn't the change's own. Each file is read once. */
export function onDefaultBranch(cwd: string, repo: Pick<Repo, "fetch_remote" | "base">): (path: string, line: string) => boolean {
  const remote = `${repo.fetch_remote}/${repo.base}`;
  const ref = git(cwd, "rev-parse", "--verify", "--quiet", `${remote}^{commit}`).ok ? remote : repo.base;
  const files = new Map<string, Set<string>>();
  return (path, line) => {
    if (!files.has(path)) {
      const r = git(cwd, "show", `${ref}:${path}`);
      files.set(path, new Set(r.ok ? r.stdout.split("\n") : []));
    }
    return files.get(path)?.has(line) ?? false;
  };
}

/** Reviews `ticket`'s change in `cwd` (its checkout, at the head being handed back). */
export function gate(c: GateCtx, t: Ticket, repo: Repo, cwd: string, reviewers?: Reviewers, o: GateOpts = {}): GateResult {
  const limits = gateLimits(c.cfg, o.graph);
  const who = reviewers ?? realReviewers(c, t, limits);
  const head = git(cwd, "rev-parse", "HEAD").stdout.trim();
  const seen = reviewRuns.get(c.db, { ticket: t.id, head });
  // A round that handed back the head already reviewed (no new commit): a head that passed passes again, so what
  // stopped it after the review (a push refused by the repo's hook) is tried again; a blocked one is decided on the
  // worker's answers to its findings.
  if (seen?.status === "pass") return { status: "pass", head, blocking: [], advisory: [], reviewers: [], again: true };
  if (seen?.status === "blocked") {
    const r = answered(c, t, repo, cwd, head, who, limits);
    if (r) return r;
  }
  if (seen) return { status: "skipped", head, why: `head ${head.slice(0, 10)} was already reviewed (${seen.status})` };
  const since = lastPass(c, t, cwd, head, limits.scope);
  const base = since?.head ?? workBase(cwd, repo, t);
  const sent = outbound(c, repo, cwd, base, limits);
  if (sent.none)
    return record(c, t, head, { status: "skipped", head, why: "no reviewable changes (only lockfiles, vendored or generated files)" });
  if (sent.hits) return record(c, t, head, { status: "secret", head, hits: sent.hits });
  const diff = sent.diff;

  const intent = `${t.title}\n\n${t.brief.slice(0, INTENT_CHARS)}`;
  const decided = decidedFindings(c.db, t.id);
  const raw = who.review({ cwd, diff, intent, decided, ...(since ? { since } : {}) });
  if (!raw.length) return record(c, t, head, { status: "unreviewed", head, why: alone([]), waits: true });
  // Merge: the same file and nearby line from both reviewers is one finding, from both.
  const merged: (Raw & { source: string })[] = [];
  for (const r of raw)
    for (const f of r.findings) {
      if (!f?.file || !f.summary) continue;
      const twin = merged.find((m) => m.file === f.file && Math.abs((m.line || 0) - (f.line || 0)) <= 3 && m.kind === f.kind);
      if (twin) twin.source = twin.source.includes(r.source) ? twin.source : `${twin.source}+${r.source}`;
      else merged.push({ ...f, source: r.source });
    }
  const full = riskOf(c.db, t).risk === "full";
  const found: Finding[] = merged.map((f) => {
    const fingerprint = fingerprintOf(f);
    const earlier = decided.findLast((d) => d.fingerprint === fingerprint);
    const v = who.verify({ cwd, diff, finding: f, full, ...(earlier ? { earlier } : {}) });
    const tracked = Boolean(earlier && ELSEWHERE.has(earlier.outcome) && v.same === true);
    const blocking = v.verdict === "confirmed" && limits.blocks.includes(f.kind) && !tracked;
    const reason =
      tracked && earlier
        ? `the same claim as ${earlier.id}, ${earlier.outcome}${earlier.why ? ` (${earlier.why.slice(0, 160)})` : ""}: not blocking. ${v.reason}`
        : v.reason;
    return {
      ...f,
      id: newId("f", (x) => findings.exists(c.db, { id: x })),
      verdict: v.verdict,
      reason,
      blocking,
      fingerprint,
    };
  });
  const blocking = found.filter((f) => f.blocking);
  const advisory = found.filter((f) => !f.blocking && f.verdict !== "rejected");
  const used = raw.map((r) => r.source);
  if (!blocking.length) return record(c, t, head, { status: "pass", head, blocking, advisory, reviewers: used }, found, since?.head);

  // Rounds count from the last step-back: once it's decided, the ticket gets its rounds again.
  const runs = reviewRuns.list(c.db, { ticket: t.id });
  const from = Math.max(0, ...runs.filter((r) => r.status === "stepback").map((r) => r.at));
  const blockedBefore = runs.filter((r) => r.status === "blocked" && r.at > from).length;
  const back = blocking.find((f) =>
    findings.list(c.db, { ticket: t.id, fingerprint: f.fingerprint, outcome: "fixed" }).some((x) => x.created_at >= from),
  );
  if (decide(c.db, "gate", t.id, { blockedBefore, back: Boolean(back) }, gateSet(c.cfg), o.graph) === "step-back") {
    const why = back
      ? `a blocking finding came back where a round fixed it (${back.file}:${back.line}: ${back.summary})`
      : "a third review still has blocking findings";
    const ticket = stepBackFor(c.db, t, repo, why, blocking);
    return record(c, t, head, { status: "stepback", head, why, ticket, blocking }, found, since?.head);
  }
  return record(c, t, head, { status: "blocked", head, round: blockedBefore + 1, blocking, advisory, reviewers: used }, found, since?.head);
}

/** What of the change since `base` goes to the reviewers: nothing (`none`, only lockfiles, vendored or generated files),
 *  nothing because the secret scan (vault values and token shapes) found one in what it adds (`hits`), or the diff with
 *  any matching line it didn't write (context, or removed) withheld. */
function outbound(c: GateCtx, repo: Repo, cwd: string, base: string, limits: GateLimits): { diff: string; none?: true; hits?: string[] } {
  const files = git(cwd, "diff", "--name-only", `${base}..HEAD`).stdout.split("\n").filter(Boolean);
  const out = files.filter((f) => !excluded(f) && !limits.exclude.some((p) => f.startsWith(p)));
  if (!out.length) return { diff: "", none: true };
  const scanned = scanDiff(
    git(cwd, "diff", `${base}..HEAD`, "--", ...out).stdout,
    (s) => exposed(s).map((n) => `vault:${n}`),
    onDefaultBranch(cwd, repo),
  );
  if (scanned.added.length) return { diff: "", hits: scanned.added };
  if (scanned.withheld)
    c.log.info("gate.withheld", `${scanned.withheld} unchanged or removed line(s) matched a secret rule: withheld from the reviewers`);
  return { diff: scanned.outbound };
}

/** A blocked head handed back again with no new commit, every blocking finding answered (refuted, filed or a
 *  duplicate, with why): the verifier reads each finding again beside the worker's answer. None still holds: a pass.
 *  One still does: the worker and the verifier disagree and another round would change nothing, so it steps back.
 *  Null when a finding has no answer, or one says it was fixed (nothing was committed to fix it). */
function answered(c: GateCtx, t: Ticket, repo: Repo, cwd: string, head: string, who: Reviewers, limits: GateLimits): GateResult | null {
  const rows = findings.list(c.db, { ticket: t.id, head, blocking: 1 });
  if (!rows.length || rows.some((f) => !f.outcome || f.outcome === "fixed")) return null;
  const sent = outbound(c, repo, cwd, workBase(cwd, repo, t), limits);
  if (sent.none || sent.hits) return null;
  const full = riskOf(c.db, t).risk === "full";
  const still: Finding[] = [];
  for (const f of rows) {
    const raw: Raw = {
      file: f.path,
      line: f.line ?? 0,
      kind: f.kind,
      severity: f.severity,
      summary: f.summary,
      failure_scenario: f.scenario,
    };
    const earlier = {
      id: f.id,
      file: f.path,
      line: f.line,
      kind: f.kind,
      summary: f.summary,
      outcome: f.outcome as string,
      why: f.outcome_why ?? "",
      fingerprint: f.fingerprint,
    };
    const v = who.verify({ cwd, diff: sent.diff, finding: raw, full, earlier });
    if (v.verdict === "confirmed")
      still.push({ ...raw, id: f.id, source: f.source, verdict: v.verdict, reason: v.reason, blocking: true, fingerprint: f.fingerprint });
  }
  const note = `answered without a new commit: ${rows.length - still.length} of ${rows.length} answer(s) held`;
  if (!still.length) {
    reviewNote(c.db, t, { status: "pass", head, blocking: [], advisory: [], reviewers: [] });
    reviewRuns.patch(c.db, { ticket: t.id, head }, { status: "pass", blocking: 0, note });
    event(c.db, "radar", "gate", t.id, { status: "pass", head, blocking: 0, advisory: 0, answered: rows.length });
    return { status: "pass", head, blocking: [], advisory: [], reviewers: [] };
  }
  const why = `the worker answered ${still.length} blocking finding(s) without changing the code, and the verifier still confirms them (${still[0]?.file}:${still[0]?.line}: ${still[0]?.summary})`;
  const ticket = stepBackFor(c.db, t, repo, why, still);
  reviewNote(c.db, t, { status: "stepback", head, why, ticket, blocking: still });
  reviewRuns.patch(c.db, { ticket: t.id, head }, { status: "stepback", blocking: still.length, note: why });
  event(c.db, "radar", "gate", t.id, { status: "stepback", head, blocking: still.length, advisory: 0, answered: rows.length });
  return { status: "stepback", head, why, ticket, blocking: still };
}

/** `since`: the head the review read from, when it read only what changed since the last one. */
function record(c: GateCtx, t: Ticket, head: string, r: GateResult, found: Finding[] = [], since?: string): GateResult {
  if (r.status === "unreviewed") {
    event(c.db, "radar", "gate", t.id, { status: r.status, head, why: r.why, reviewers: [] });
    return r;
  }
  reviewNote(c.db, t, r);
  reviewRuns.insert(c.db, {
    ticket: t.id,
    head,
    status: r.status,
    blocking: "blocking" in r ? r.blocking.length : 0,
    advisory: "advisory" in r ? r.advisory.length : 0,
    at: nowMs(),
    note:
      r.status === "secret"
        ? r.hits.join(", ")
        : r.status === "skipped" || r.status === "stepback"
          ? r.why
          : "reviewers" in r && r.reviewers.length < 2
            ? alone(r.reviewers)
            : null,
  });
  const round = r.status === "blocked" ? r.round : null;
  for (const f of found)
    findings.insert(c.db, {
      id: f.id,
      ticket: t.id,
      head,
      source: f.source,
      path: f.file,
      line: f.line ?? null,
      kind: f.kind,
      severity: f.severity,
      summary: f.summary,
      scenario: f.failure_scenario ?? "",
      verdict: f.verdict,
      reason: f.reason ?? "",
      blocking: f.blocking ? 1 : 0,
      fingerprint: f.fingerprint,
      round,
      created_at: nowMs(),
      class: f.class?.trim() || null,
    });
  if (found.length) learnFromFindings(c.db);
  event(c.db, "radar", "gate", t.id, {
    status: r.status,
    head,
    blocking: "blocking" in r ? r.blocking.length : 0,
    advisory: "advisory" in r ? r.advisory.length : 0,
    ...("reviewers" in r ? { reviewers: r.reviewers, ...(r.reviewers.length < 2 ? { alone: true } : {}) } : {}),
    ...(since ? { since } : {}),
  });
  return r;
}

const findingLine = (f: { path: string; line: number | null; severity: string; summary: string }) =>
  `- ${f.path}${f.line ? `:${f.line}` : ""} (${f.severity}): ${f.summary}`;

/** The ticket's story note for a review (src/tasks/story.ts): what a blocked round found, how the findings since the
 *  last pass were settled when one passes, why it stepped back. Called before the review is recorded, so the last
 *  pass it reads is an earlier one. */
function reviewNote(db: Db, t: Ticket, r: GateResult): void {
  if (r.status === "blocked") {
    const adv = r.advisory.length;
    noteFromRadar(db, t.id, "review", [
      `Review round ${r.round}: ${r.blocking.length} blocking finding${r.blocking.length === 1 ? "" : "s"}${adv ? `, ${adv} advisory` : ""}.`,
      ...r.blocking.map((f) => findingLine({ path: f.file, line: f.line ?? null, severity: f.severity, summary: f.summary })),
    ]);
  } else if (r.status === "pass" && !r.again) {
    const since = Math.max(
      0,
      ...reviewRuns
        .list(db, { ticket: t.id })
        .filter((x) => x.status === "pass")
        .map((x) => x.at),
    );
    const settled = findings.list(db, { ticket: t.id, blocking: 1 }).filter((f) => f.created_at > since && f.outcome);
    const adv = r.advisory.length;
    noteFromRadar(db, t.id, "review", [
      `Review passed${adv ? ` with ${adv} advisory finding${adv === 1 ? "" : "s"}` : ""}.`,
      ...(settled.length ? ["How the blocking findings were settled:"] : []),
      ...settled.map((f) => `${findingLine(f)} (${f.outcome}${f.outcome_why ? `: ${f.outcome_why}` : ""})`),
    ]);
  } else if (r.status === "stepback")
    noteFromRadar(db, t.id, "review", [`Review stopped converging, so a step-back is looking at the approach: ${r.why}`]);
}

/** What a review_runs note says when fewer than two reviewers ran. */
const alone = (reviewers: string[]) =>
  reviewers.length ? `${reviewers[0]} reviewed alone: no second reviewer could run` : "no reviewer could run";

function stepBackFor(db: Db, t: Ticket, repo: Repo, why: string, blocking: Finding[]): string {
  const ledger = findingLedger(db, t.id);
  const s = createTicket(db, "radar", {
    title: `Step back: ${t.id} isn't converging in review`.slice(0, 120),
    repo: repo.name,
    stage: STAGE.stepback,
    base: t.branch ?? t.base ?? repo.base,
    priority: 1,
    labels: ["stepback", `ticket:${t.id}`],
    status: "todo",
    brief: [
      `${t.id} ("${t.title}") isn't converging in review: ${why}. It doesn't go back to a worker until this is decided.`,
      "",
      "Blocking now:",
      ...blocking.map((f) => `- ${f.file}:${f.line} (${f.kind}) ${f.summary}: ${f.failure_scenario}`),
      "",
      "The ledger (every finding, its round and what became of it):",
      ...ledger.map(
        (l) =>
          `- ${l.id} ${l.path}:${l.line ?? ""} ${l.kind}, ${l.verdict}${l.round ? `, round ${l.round}` : ""}${l.outcome ? `: ${l.outcome}${l.outcome_why ? ` (${l.outcome_why.slice(0, 120)})` : ""}` : ""}: ${l.summary}`,
      ),
      "",
      `The ticket's brief:\n${t.brief}`,
      "",
      `Its latest handoff:\n${t.handoff || "(none)"}`,
    ].join("\n"),
  });
  event(db, "radar", "review_stepback", t.id, { why, ticket: s.id });
  return s.id;
}

/** The handoff a blocked round goes back with: sort first, fix the class, record every outcome. */
export function roundBrief(r: Extract<GateResult, { status: "blocked" }>, ticket: string): string {
  return [
    `## Review round ${r.round}: ${r.blocking.length} blocking finding(s) (head ${r.head.slice(0, 10)})`,
    "Sort every finding before fixing any: fix it, refute it (with the evidence), or file it elsewhere. A fix covers the class: search for every instance of the same mistake and fix them in one commit, with a test that fails first.",
    `Record each outcome: \`radar finding <id> fixed|refuted|filed|duplicate --why "…"\`. Hand-back is refused until every one has one.${r.round >= 2 ? " This is the last round: a third blocked review steps back instead." : ""}`,
    ...r.blocking.map(
      (f) =>
        `- ${f.id} ${f.file}:${f.line} (${f.kind}, ${f.source}): ${f.summary}\n  Scenario: ${f.failure_scenario}\n  Verified: ${f.reason}`,
    ),
    ...(r.advisory.length
      ? ["", "Advisory (not blocking; fix only if trivial, else leave it):", ...r.advisory.map((f) => `- ${f.file}:${f.line} ${f.summary}`)]
      : []),
    "",
    `(ticket ${ticket})`,
  ].join("\n");
}

/** The summary a passed review leaves in the handoff. */
export function passNote(r: Extract<GateResult, { status: "pass" }>): string {
  const by = r.again
    ? "this head passed before; nothing changed since"
    : r.reviewers.length
      ? r.reviewers.join(" + ")
      : "every blocking finding answered, and the verifier agreed";
  return [
    `## Review: passed (${by}, head ${r.head.slice(0, 10)})`,
    r.advisory.length ? "Advisory findings, not blocking:" : "No findings.",
    ...r.advisory.map((f) => `- ${f.file}:${f.line} (${f.kind}, ${f.verdict}) ${f.summary}`),
  ].join("\n");
}

/** Blocking findings from the last blocked round that have no outcome yet. */
export function openFindings(db: Db, ticket: string): { id: string; path: string; line: number | null; summary: string }[] {
  return openFindingRows(db, ticket);
}

export const OUTCOMES = ["fixed", "refuted", "filed", "duplicate"] as const;
export function setOutcome(db: Db, actor: Actor, id: string, outcome: string, why: string): void {
  if (!OUTCOMES.includes(outcome as never)) throw new Error(`the outcome is one of ${OUTCOMES.join(", ")}`);
  if (!why.trim()) throw new Error("say why (--why): the next reviewer and the step-back read it");
  const changed = findings.patch(db, id, { outcome, outcome_why: why.trim(), updated_at: nowMs() });
  if (!changed) throw new Error(`no finding ${id}`);
  event(db, actor, "finding_outcome", null, { finding: id, outcome });
}

/** The gate's reviewers (reviewTwice) and verifier. */
/** `starting`: called as each reviewer starts, replacements for one that failed included (the hand-back's claim is
 *  extended there, since the gate runs synchronously and the worker's heartbeat can't fire). */
export function realReviewers(c: GateCtx, t: Ticket, limits: GateLimits = gateLimits(c.cfg), starting?: () => void): Reviewers {
  const ac = { db: c.db, home: c.home, cfg: c.cfg, log: c.log };
  const task = (diff: string, intent: string, decided: Decided[], since?: Since) => {
    const earlier = decidedText(decided);
    const last = since ? `${sinceText(since)}\n\n` : "";
    const what = since ? `The diff (${since.head.slice(0, 10)} to head)` : "The diff (base to head)";
    return `What the change is for:\n${intent}\n\n${last}${earlier ? `${earlier}\n\n` : ""}${what}:\n\`\`\`diff\n${diff.slice(0, 300_000)}\n\`\`\``;
  };
  return {
    review({ cwd, diff, intent, decided, since }) {
      return reviewTwice(c, cwd, task(diff, intent, decided, since), t, limits, starting);
    },
    verify({ cwd, diff, finding, full, earlier }) {
      const before = earlier
        ? `\n\nAn earlier round's finding at the same place, and what was decided about it:\n${JSON.stringify({ id: earlier.id, file: earlier.file, line: earlier.line, kind: earlier.kind, summary: earlier.summary, outcome: earlier.outcome, why: earlier.why }, null, 2)}`
        : "";
      const chosen = chooseRole(ac, { ticket: t, stage: STAGE.gateVerify });
      const r = runRole(ac, {
        role: chosen.role,
        stage: STAGE.gateVerify,
        workflow: chosen.workflow,
        task: "Verify this finding.",
        cwd,
        timeoutMs: limits.verifyMinutes * 60_000,
        ticket: t,
        ...(full ? { tier: "frontier" as const } : {}),
        input: `The finding:\n${JSON.stringify(finding, null, 2)}${before}\n\nThe diff:\n\`\`\`diff\n${diff.slice(0, 200_000)}\n\`\`\``,
        reply: VERDICT,
      });
      // A verifier that failed, or whose answer didn't fit, leaves the finding plausible.
      if (!r.ok || !r.reply) return { verdict: "plausible", reason: `the verifier failed: ${r.error ?? "unknown"}` };
      return { verdict: r.reply.verdict, reason: r.reply.reason, ...(earlier ? { same: r.reply.same_as_earlier === true } : {}) };
    },
  };
}

/** Why no reviewer of the gate could start on `t`'s change now (each held, switched off or not named), or null: one
 *  can. */
export function reviewerBlocked(c: GateCtx, t: Ticket, limits: GateLimits = gateLimits(c.cfg)): string | null {
  const { role } = chooseRole(c, { ticket: t, stage: STAGE.gateReview, repo: t.repo ?? null });
  if (routesFor(c.cfg, role, loadRole(c.home, role).tier, installed).from.startsWith("harness ")) return null;
  const named = (r: Route) => !limits.configurations.length || limits.configurations.some((p) => routeText(r).startsWith(p));
  const p = routeForWork(
    c.cfg,
    c.home,
    { role, stage: STAGE.gateReview },
    { installed, held: (_account, r) => heldWhy(c, r), fits: (r) => (named(r) ? null : "the review gate doesn't name it") },
  );
  return p.route ? null : p.why;
}

/** A configuration's model, ignoring connection and effort. */
const modelOf = (r: Route) => `${r.harness}/${r.model ?? "default"}`;

/** Reviews on the first `reviewers` (two) models in the reviewer's routes that can run, of those the gate names (the gate-review stage's role: code-reviewer
 *  unless a workflow names another), each chosen as every agent start is (routeForWork): a configuration switched off,
 *  held (its connection, or its model there for its own limit) or over a cap gives its place to the next, and so does
 *  one whose review fails. A model reviews once. A model whose run stopped on the agent being down (a limit or cap hit
 *  mid-run) may still review on another connection. `starting` is called before each review starts. */
export function reviewTwice(
  c: GateCtx,
  cwd: string,
  input: string,
  t: Ticket | null = null,
  limits: GateLimits = gateLimits(c.cfg),
  starting?: () => void,
): { source: string; findings: Raw[] }[] {
  const { role, workflow } = chooseRole(c, { ticket: t, stage: STAGE.gateReview, repo: t?.repo ?? null });
  const out: { source: string; findings: Raw[] }[] = [];
  const ask = (route?: Route): { got: { source: string; findings: Raw[] } | null; down: boolean } => {
    starting?.();
    const r = runRole(c, {
      role,
      stage: STAGE.gateReview,
      workflow,
      task: "Review this change.",
      input,
      cwd,
      timeoutMs: limits.reviewMinutes * 60_000,
      ticket: t,
      ...(route ? { route } : {}),
      reply: REVIEW,
    });
    // A review whose answer didn't fit its shape failed like any other: its place goes to the next model.
    if (!r.ok || !r.reply) {
      c.log.warn("gate.reviewer", `the review (${r.ranOn}) failed: ${redact(r.error ?? "unknown").slice(0, 300)}`);
      return { got: null, down: isAgentDown(r.error) };
    }
    return { got: { source: r.ranOn || "reviewer", findings: r.reply.findings }, down: false };
  };
  if (routesFor(c.cfg, role, loadRole(c.home, role).tier, installed).from.startsWith("harness ")) {
    const { got } = ask();
    if (got) out.push(got);
    return out;
  }
  // Models that reviewed, or failed for a reason of their own (not their connection being down); configurations tried.
  const done = new Set<string>();
  const tried = new Set<string>();
  const want = Math.max(1, limits.reviewers);
  // Only the configurations the gate names, when it names any: a prefix of `harness/connection/model@effort`.
  const named = (r: Route) => !limits.configurations.length || limits.configurations.some((p) => routeText(r).startsWith(p));
  while (out.length < want) {
    const p = routeForWork(
      c.cfg,
      c.home,
      { role, stage: STAGE.gateReview },
      {
        installed,
        held: (_account, r) => heldWhy(c, r),
        fits: (r) =>
          !named(r)
            ? "the review gate doesn't name it"
            : done.has(modelOf(r))
              ? "its model had its turn"
              : tried.has(routeText(r))
                ? "its review failed"
                : null,
      },
    );
    if (!p.route) {
      c.log.info("gate.reviewer", p.why);
      break;
    }
    tried.add(routeText(p.route));
    const { got, down } = ask(p.route);
    if (got) out.push(got);
    if (got || !down) done.add(modelOf(p.route));
  }
  if (out.length < want) c.log.info("gate.reviewer", `${out.length} reviewer(s): no other route can run`);
  return out;
}
