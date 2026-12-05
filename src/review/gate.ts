// The gate (docs/ARCHITECTURE.md, "The development loop"): one independent review of a worker's code before the person
// sees it, in the worker's own process while it still holds the checkout.
//
//   1. Once per head commit: a head already reviewed is never reviewed again.
//   2. What goes out: the diff from where the work sits (its stack base), minus what the path policy keeps home
//      (lockfiles, vendored and generated files), after the secret scan. A secret stops the run; nothing is sent.
//   3. Blind review: two different models, each without the other (reviewTwice).
//   4. Every finding verified against the code (the verifier role: one tier cheaper, except at full risk).
//   5. Severity: blocking = verified (confirmed) and about correctness or security; everything else is advisory, goes
//      in the handoff, and never starts a round (good enough ships).
//   6. Rounds: blocking findings send the work back, sorted first (fix, refute, file), with the class fixed and every
//      outcome recorded. One round, a second for verified correctness or security, never a third: a blocked third
//      review, or a blocking finding back in a place a round claimed to fix, is a step-back instead.
//   7. Memory across rounds: reviewers get the whole brief (its scope included) and every earlier finding with what
//      was decided about it and why. A finding that comes back where one was filed elsewhere, or marked a duplicate,
//      stops blocking only when the verifier says it's the same claim; anything else blocks, shown beside the earlier
//      decision (once the scope sat past the brief's first 1200 characters, and a filed finding blocked again).

import { type Actor, type Db, event } from "../data/db.ts";
import { decidedFindingRows, findingLedger, openFindingRows } from "../data/queries/review.ts";
import * as findings from "../data/tables/findings.ts";
import * as reviewRuns from "../data/tables/review-runs.ts";
import type { Tool } from "../harness/harness.ts";
import { parseJsonReply, routeBlocked, runRole } from "../harness/index.ts";
import { connectionKeyEnv } from "../harness/kit.ts";
import { adapter, installed } from "../harness/registry.ts";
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
import { codexAuth } from "../services/codex.ts";
import { riskOf } from "../tasks/risk.ts";
import { createTicket, type Ticket } from "../tasks/tickets.ts";
import { learnFromFindings } from "./learn.ts";
import { scanDiff } from "./secrets.ts";

export type GateCtx = { db: Db; home: Home; cfg: Config; log: Logger };
export type Raw = {
  file: string;
  line: number;
  kind: string;
  severity: string;
  summary: string;
  failure_scenario: string;
  evidence?: string;
  class?: string;
};
export type Finding = Raw & { id: string; source: string; verdict: string; reason: string; blocking: boolean; fingerprint: string };
export type GateResult =
  | { status: "pass"; head: string; blocking: Finding[]; advisory: Finding[]; reviewers: string[] }
  | { status: "blocked"; head: string; round: number; blocking: Finding[]; advisory: Finding[]; reviewers: string[] }
  | { status: "stepback"; head: string; why: string; ticket: string; blocking: Finding[] }
  | { status: "secret"; head: string; hits: string[] }
  | { status: "skipped"; head: string; why: string };

/** Who reviews and who verifies: real models in production, fakes in tests. */
/** How long one review (the configured reviewer, then Codex) and one verification may take: the gate is synchronous,
 *  so a worker promises its lease past each step before it starts (runGate in src/conductor/worker.ts). */
export const REVIEW_TIMEOUT_MS = 20 * 60_000;
export const VERIFY_TIMEOUT_MS = 10 * 60_000;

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

export type Reviewers = {
  review: (o: { cwd: string; diff: string; intent: string; decided: Decided[] }) => { source: string; findings: Raw[] }[];
  /** `earlier`: a decided finding at the same place; `same` in the answer says whether this one makes the same claim. */
  verify: (o: { cwd: string; diff: string; finding: Raw; full: boolean; earlier?: Decided }) => {
    verdict: string;
    reason: string;
    same?: boolean;
  };
};

/** Outcomes that put a finding's defect somewhere other than this change: when it comes back, it needn't block. */
const ELSEWHERE = new Set(["filed", "duplicate"]);
/** How much of the brief reviewers get: all of any brief a person or the lead writes. */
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

/** Why a changed file stays out of the review , or null. */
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
  // The base as it stands: the remote's copy, unless there's none (a repo with no remote) or the local branch has all
  // of it and more (a trunk work lands on locally). Diffing against a missing remote ref found "no changes" and skipped
  // the review entirely.
  const remoteRef = `${repo.fetch_remote}/${baseName}`;
  const has = (ref: string) => git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).ok;
  const localAhead =
    has(`refs/heads/${baseName}`) && (!has(remoteRef) || git(cwd, "merge-base", "--is-ancestor", remoteRef, `refs/heads/${baseName}`).ok);
  const baseRef = localAhead ? `refs/heads/${baseName}` : remoteRef;
  return git(cwd, "merge-base", baseRef, "HEAD").stdout.trim() || baseRef;
}

/** Reviews `ticket`'s change in `cwd` (its checkout, at the head being handed back). */
export function gate(c: GateCtx, t: Ticket, repo: Repo, cwd: string, reviewers: Reviewers = realReviewers(c, t)): GateResult {
  const head = git(cwd, "rev-parse", "HEAD").stdout.trim();
  const seen = reviewRuns.get(c.db, { ticket: t.id, head });
  if (seen) return { status: "skipped", head, why: `head ${head.slice(0, 10)} was already reviewed (${seen.status})` };
  const base = workBase(cwd, repo, t);
  const files = git(cwd, "diff", "--name-only", `${base}..HEAD`).stdout.split("\n").filter(Boolean);
  const out = files.filter((f) => !excluded(f));
  if (!out.length)
    return record(c, t, head, { status: "skipped", head, why: "no reviewable changes (only lockfiles, vendored or generated files)" });
  // Nothing outbound until the secret scan passes: known vault values and well-known token shapes. What the change
  // adds stops the run; a matching line it didn't write (context, or removed) is withheld from what's sent instead.
  const scanned = scanDiff(git(cwd, "diff", `${base}..HEAD`, "--", ...out).stdout, (s) => exposed(s).map((n) => `vault:${n}`));
  if (scanned.added.length) return record(c, t, head, { status: "secret", head, hits: scanned.added });
  if (scanned.withheld)
    c.log.info("gate.withheld", `${scanned.withheld} unchanged or removed line(s) matched a secret rule: withheld from the reviewers`);
  const diff = scanned.outbound;

  const intent = `${t.title}\n\n${t.brief.slice(0, INTENT_CHARS)}`;
  const decided = decidedFindings(c.db, t.id);
  const raw = reviewers.review({ cwd, diff, intent, decided });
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
    const v = reviewers.verify({ cwd, diff, finding: f, full, ...(earlier ? { earlier } : {}) });
    // Filed elsewhere or a duplicate, and the verifier says it's that same claim: tracked already, so it doesn't block.
    const tracked = Boolean(earlier && ELSEWHERE.has(earlier.outcome) && v.same === true);
    const blocking = v.verdict === "confirmed" && (f.kind === "correctness" || f.kind === "security") && !tracked;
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
  if (!blocking.length) return record(c, t, head, { status: "pass", head, blocking, advisory, reviewers: used }, found);

  // Rounds: never a third; and a blocking finding back where a round claimed to fix it is a step-back.
  const blockedBefore = reviewRuns.count(c.db, { ticket: t.id, status: "blocked" });
  const back = blocking.find((f) => findings.exists(c.db, { ticket: t.id, fingerprint: f.fingerprint, outcome: "fixed" }));
  if (blockedBefore >= 2 || back) {
    const why = back
      ? `a blocking finding came back where a round fixed it (${back.file}:${back.line}: ${back.summary})`
      : "a third review still has blocking findings";
    const ticket = stepBackFor(c.db, t, repo, why, blocking);
    return record(c, t, head, { status: "stepback", head, why, ticket, blocking }, found);
  }
  return record(c, t, head, { status: "blocked", head, round: blockedBefore + 1, blocking, advisory, reviewers: used }, found);
}

function record(c: GateCtx, t: Ticket, head: string, r: GateResult, found: Finding[] = []): GateResult {
  reviewRuns.insert(c.db, {
    ticket: t.id,
    head,
    status: r.status,
    blocking: "blocking" in r ? r.blocking.length : 0,
    advisory: "advisory" in r ? r.advisory.length : 0,
    at: nowMs(),
    note: r.status === "secret" ? r.hits.join(", ") : r.status === "skipped" || r.status === "stepback" ? r.why : null,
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
  });
  return r;
}

function stepBackFor(db: Db, t: Ticket, repo: Repo, why: string, blocking: Finding[]): string {
  const ledger = findingLedger(db, t.id);
  const s = createTicket(db, "radar", {
    title: `Step back: ${t.id} isn't converging in review`.slice(0, 120),
    repo: repo.name,
    role: "stepback",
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
  return [
    `## Review: passed (${r.reviewers.join(" + ")}, head ${r.head.slice(0, 10)})`,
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

// ------------------------------------------------------------------------------------------ the real reviewers

/** The gate's reviewers (reviewTwice) and verifier. */
export function realReviewers(c: GateCtx, t: Ticket): Reviewers {
  const ac = { db: c.db, home: c.home, cfg: c.cfg, log: c.log };
  const task = (diff: string, intent: string, decided: Decided[]) => {
    const earlier = decidedText(decided);
    return `What the change is for:\n${intent}\n\n${earlier ? `${earlier}\n\n` : ""}The diff (base to head):\n\`\`\`diff\n${diff.slice(0, 300_000)}\n\`\`\``;
  };
  return {
    review({ cwd, diff, intent, decided }) {
      return reviewTwice(c, cwd, task(diff, intent, decided), t);
    },
    verify({ cwd, diff, finding, full, earlier }) {
      const before = earlier
        ? `\n\nAn earlier round's finding at the same place, and what was decided about it:\n${JSON.stringify({ id: earlier.id, file: earlier.file, line: earlier.line, kind: earlier.kind, summary: earlier.summary, outcome: earlier.outcome, why: earlier.why }, null, 2)}`
        : "";
      const r = runRole(ac, {
        role: "verifier",
        task: "Verify this finding.",
        cwd,
        timeoutMs: VERIFY_TIMEOUT_MS,
        ticket: t,
        ...(full ? { tier: "frontier" as const } : {}),
        input: `The finding:\n${JSON.stringify(finding, null, 2)}${before}\n\nThe diff:\n\`\`\`diff\n${diff.slice(0, 200_000)}\n\`\`\``,
      });
      try {
        if (!r.ok) return { verdict: "plausible", reason: `the verifier failed: ${r.error ?? "unknown"}` };
        // A reply without a verdict we know (or none at all) is no verdict: plausible, never a crash on the insert.
        const v = parseJsonReply<{ verdict?: unknown; reason?: unknown; same_as_earlier?: unknown }>(r.text) ?? {};
        const verdict =
          typeof v.verdict === "string" && ["confirmed", "plausible", "rejected"].includes(v.verdict.toLowerCase())
            ? v.verdict.toLowerCase()
            : "plausible";
        // Only a plain true counts as the same claim: anything else blocks as usual.
        return {
          verdict,
          reason:
            typeof v.reason === "string"
              ? v.reason
              : verdict === "plausible" && v.verdict === undefined
                ? "the verifier gave no verdict"
                : "",
          ...(earlier ? { same: v.same_as_earlier === true } : {}),
        };
      } catch {
        return { verdict: "plausible", reason: "the verifier's answer wasn't usable" };
      }
    },
  };
}

/** A configuration's model, ignoring connection and effort. */
const modelOf = (r: Route) => `${r.harness}/${r.model ?? "default"}`;

/** Reviews on the first two models in the code-reviewer's routes that can run. A route that's blocked, or whose
 *  review fails, gives its place to the next; a model reviews once. A place still open goes to the Codex service when
 *  it's set up and no Codex model has reviewed. */
export function reviewTwice(c: GateCtx, cwd: string, input: string, t: Ticket | null = null): { source: string; findings: Raw[] }[] {
  const role = "code-reviewer";
  const out: { source: string; findings: Raw[] }[] = [];
  const ask = (route?: Route): { source: string; findings: Raw[] } | null => {
    const r = runRole(c, {
      role,
      task: "Review this change.",
      input,
      cwd,
      timeoutMs: REVIEW_TIMEOUT_MS,
      ticket: t,
      ...(route ? { route } : {}),
    });
    if (!r.ok) {
      c.log.warn("gate.reviewer", `the review (${r.ranOn}) failed: ${redact(r.error ?? "unknown").slice(0, 300)}`);
      return null;
    }
    try {
      return { source: r.ranOn || "reviewer", findings: parseJsonReply<{ findings: Raw[] }>(r.text).findings ?? [] };
    } catch (e) {
      c.log.warn("gate.reviewer", `the review (${r.ranOn}) wasn't usable JSON: ${(e as Error).message}`);
      return null;
    }
  };
  const { routes, from } = routesFor(c.cfg, role, loadRole(c.home, role).tier, installed);
  const tried = new Set<string>();
  if (from.startsWith("harness ")) {
    const one = ask();
    if (one) out.push(one);
  } else
    for (const route of routes) {
      if (out.length === 2) break;
      if (tried.has(modelOf(route))) continue;
      const why = installed(route.harness) ? routeBlocked(c, route) : `${adapter(route.harness).label} isn't installed`;
      if (why) {
        c.log.info("gate.reviewer", `${routeText(route)} doesn't review: ${why}`);
        continue;
      }
      tried.add(modelOf(route));
      const got = ask(route);
      if (got) out.push(got);
    }
  if (out.length < 2 && ![...tried].some((m) => m.startsWith("codex/"))) {
    const codex = codexReview(c, cwd, input, t);
    if (codex) out.push({ source: "codex", findings: codex });
  }
  if (out.length < 2) c.log.info("gate.reviewer", `${out.length} reviewer(s): no other route can run`);
  return out;
}

/** Whether the second reviewer may run on this configuration, like any agent Radar starts: your switches and the
 *  privacy switch (layerOff), then the connection's hold and spending cap. Null when it may, else why not. */
export const codexBlocked = (c: Pick<GateCtx, "db" | "cfg">, route: Route): string | null => routeBlocked(c, route);

/** The second reviewer's tools: it reads, nothing else (Codex's read-only sandbox follows from them). */
const CODEX_REVIEW_TOOLS: Tool[] = ["read", "grep", "find"];

/** Codex as the second reviewer: the code-reviewer role on the configuration its sign-in fixes (codex/subscription on
 *  the ChatGPT plan, codex/api on the vault key), run by runRole on that configuration like any one-shot agent: every
 *  tool call goes through Radar's hook under the code-reviewer's policy, your ~/.codex config isn't read (no MCP
 *  servers or web search of yours), and its sandbox is read-only. It runs only when that configuration may
 *  (codexBlocked); runRole records the run on the usage ledger under its connection, and a usage limit or a lost login
 *  as the agent stopping on that connection (an agent_exit), so the connection is held for everyone. Null when it
 *  doesn't review: the configured reviewer then reviews alone. */
export function codexReview(c: GateCtx, cwd: string, input: string, t: Ticket | null = null): Raw[] | null {
  const auth = codexAuth(c);
  if (!auth.via) {
    c.log.info("gate.codex", `${auth.why}; the configured model reviews alone`);
    return null;
  }
  const route: Route = { harness: "codex", connection: auth.via === "chatgpt" ? "subscription" : "api", model: null, effort: null };
  const blocked = codexBlocked(c, route);
  if (blocked) {
    c.log.info("gate.codex", `Codex doesn't review: ${blocked}; the configured model reviews alone`);
    return null;
  }
  const on = routeText(route);
  try {
    // The key codexAuth found (the vault's OPENAI_API_KEY, or the legacy OPEN_AI_API_KEY) is in this one process's
    // environment only, in the variables codex/api's key travels in; on the ChatGPT plan, the connection's environment
    // (runRole's) withholds any key your shell exports.
    const keyed = auth.via === "key" ? adapter(route.harness).connections?.find((x) => x.id === route.connection) : undefined;
    const r = runRole(c, {
      role: "code-reviewer",
      task: "Review this change.",
      input,
      cwd,
      timeoutMs: REVIEW_TIMEOUT_MS,
      ticket: t,
      route,
      tools: CODEX_REVIEW_TOOLS,
      ...(auth.via === "key" && keyed ? { connectionEnv: connectionKeyEnv(keyed, auth.key) } : {}),
    });
    if (!r.ok) {
      c.log.warn(
        "gate.codex",
        `Codex's review (${on}) failed: ${redact(r.error ?? "unknown").slice(0, 500)}; the configured model reviews alone`,
      );
      return null;
    }
    return parseJsonReply<{ findings: Raw[] }>(r.text).findings ?? [];
  } catch (e) {
    c.log.warn(
      "gate.codex",
      `Codex's review (${on}) wasn't usable: ${redact((e as Error).message).slice(0, 300)}; the configured model reviews alone`,
    );
    return null;
  }
}
