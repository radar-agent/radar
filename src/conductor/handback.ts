// Handing a ticket back (`radar done`): a worker's own hand-back, checked (its code committed, no WIP commits, a PR
// draft, every blocking finding answered) and sent through the review gate; or someone else's, which asks the run
// working on it to stop and hand it on.
import { dirname } from "node:path";
import { type Db, event } from "../data/db.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { mediaProblem } from "../forge/media.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { run } from "../lib/run.ts";
import { slotOfTicket } from "../pool/pool.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { settledRefs } from "../prs/prs.ts";
import { headAddsNothing, noteSuperseded } from "../prs/superseded.ts";
import { perform, type Record_ } from "../resources/registry.ts";
import { openFindings } from "../review/gate.ts";
import { type FinishTo, finish, handBackClaimed } from "../tasks/finish.ts";
import { applyPlan, isPlanPass, planKey, planProblem } from "../tasks/planpass.ts";
import { draftPath, readDraft } from "../tasks/pr-draft.ts";
import { riskOf, riskyPaths, setRisk } from "../tasks/risk.ts";
import { isGated, STAGE, stageOf } from "../tasks/stages.ts";
import { mustGet, type Ticket } from "../tasks/tickets.ts";
import { LEAD_DECIDES, OUTCOMES, type Outcome } from "./worker.ts";

type Ctx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

/** What a hand-back did. `refused`: why the worker's code isn't ready (the CLI shows it as a usage error). */
export type HandBack =
  | { done: "moved"; status: string }
  | { done: "refused"; why: string }
  | { done: "pending" }
  | { done: "asked" }
  | { done: "finished"; status: string; outcome: Outcome | null };

/** Hands `id` back to `to`. `own`: the caller is the run working on it (RADAR_TICKET and RADAR_EPOCH); `remote`: that
 *  run is on another machine (its node checked the checkout and pushed the branch, and sent the files it touched). */
export function handBack(
  c: Ctx,
  id: string,
  o: {
    to: FinishTo;
    handoff?: string;
    outcome: Outcome | null;
    own: boolean;
    epoch?: number;
    remote: string | null;
    remoteFiles: string[];
  },
): HandBack {
  const t = mustGet(c.db, id);
  if (t.status !== "in_progress") {
    const s = perform(c, "ticket", "patch", { id, input: { status: o.to, ...(o.handoff ? { handoff: o.handoff } : {}) } }) as Record_;
    return { done: "moved", status: String(s.status) };
  }
  const { own, remote, outcome, to } = o;
  if (outcome && !OUTCOMES.includes(outcome)) return { done: "refused", why: `--outcome is one of ${OUTCOMES.join(", ")}` };
  // A worker passes its own epoch; a human overrides with the current one.
  const epoch = own ? (o.epoch as number) : t.claim_epoch;
  if (own && to === "review" && !(outcome && LEAD_DECIDES.includes(outcome))) {
    if (remote) raiseRisk(c, t, o.remoteFiles);
    const problem = remote ? null : handBackProblem(c, t);
    if (problem) return { done: "refused", why: `not ready to hand back: ${problem}` };
    const open = openFindings(c.db, id);
    if (open.length)
      return {
        done: "refused",
        why: `record what you did about each blocking finding first (radar finding <id> fixed|refuted|filed|duplicate --why "…"): ${open.map((f) => `${f.id} ${f.path}:${f.line ?? ""}`).join(", ")}`,
      };
    // Code goes through the gate before the person sees it: the worker reviews it once the agent has exited.
    if (gated(c, t)) {
      event(c.db, c.actor, "handback_pending", id, { epoch, handoff: o.handoff ?? "", outcome });
      return { done: "pending" };
    }
  }
  // Someone else handing back a ticket whose worker runs here: the run stops its agent and hands it on itself, so the
  // checkout goes back to the pool only once nothing writes to it, with its uncommitted work saved as a WIP commit.
  if (!own) {
    const r = handBackClaimed(c, c.actor, id, to, { handoff: o.handoff });
    if (r === "asked") return { done: "asked" };
    if (!r) throw new Error(`${id} isn't in progress any more; nothing changed`);
    return { done: "finished", status: r.status, outcome: null };
  }
  // A plan pass's batch is checked while its run can still fix it, then applied as it closes (src/tasks/planpass.ts).
  // One handed back as a proposal (it couldn't plan) goes to the lead like any other.
  if (own && isPlanPass(t) && (!outcome || outcome === "proceed")) {
    const problem = planProblem(c.db, t, o.handoff ?? "");
    if (problem) return { done: "refused", why: problem };
    const key = planKey(c.db, t);
    const after = finish(c, c.actor, id, epoch, "done", { handoff: o.handoff });
    if (!after) throw new Error(`${id}'s claim moved on (epoch ${epoch} is stale); nothing changed`);
    try {
      applyPlan(c.db, after, o.handoff ?? "", key);
    } catch (e) {
      event(c.db, c.actor, "plan_failed", id, {
        stream: after.labels.find((l) => l.startsWith("stream:"))?.slice(7),
        why: (e as Error).message,
      });
    }
    return { done: "finished", status: after.status, outcome };
  }
  // A PR round's head test-merged onto the PR's base in the checkout the worker holds, before it goes back to the pool.
  const superseded = t.stage === STAGE.prRound && t.claim_epoch === epoch ? roundSuperseded(c, t) : null;
  // The outcome is the ticket's before it's released, so what a release decides (a PR not shepherded closes its ticket,
  // a proposal stays) reads it.
  if (outcome && t.claim_epoch === epoch) tickets.patch(c.db, id, { outcome });
  const after = finish(c, c.actor, id, epoch, to, { handoff: o.handoff });
  if (!after) throw new Error(`${id}'s claim moved on (epoch ${epoch} is stale); nothing changed`);
  if (outcome) event(c.db, c.actor, "outcome", id, { outcome });
  if (superseded) noteSuperseded(c.db, c.actor, superseded.row, { head: superseded.row.head_sha, how: "test-merge", ticket: id });
  return { done: "finished", status: after.status, outcome };
}

/** The PR whose round `t` is, when its head adds nothing to its base (test-merged in the run's own checkout, which
 *  is never made for this), or null: not superseded, not known, or no checkout to tell in. */
function roundSuperseded(c: Ctx, t: Ticket): { row: prs.PrRow } | null {
  const row = prs.find(c.db, { ticket: t.id });
  const slot = slotOfTicket(c.db, t.id);
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (row?.state !== "OPEN" || !row.shepherd || !row.base_ref || !slot || !repo) return null;
  return headAddsNothing(slot.path, repo.fetch_remote, row.base_ref) ? { row } : null;
}

/** Whether a ticket's hand-back goes through the gate: code (a checkout and new commits), from a stage that's gated
 *  (src/tasks/stages.ts): a ticket's own build, its rounds on its own PR included. */
function gated(c: Ctx, t: Ticket): boolean {
  if (c.cfg.gate !== "on" || !t.repo || !t.branch || !(slotOfTicket(c.db, t.id) || process.env.RADAR_REMOTE_RUN)) return false;
  return isGated(stageOf(t));
}

/** Why a worker's code isn't ready for the person yet: uncommitted changes, Radar WIP commits, or commits with no
 * pull request draft. Null when it's ready (or there's no checkout or no new commits to judge). */
export function handBackProblem(c: Ctx, t: Ticket): string | null {
  const slot = slotOfTicket(c.db, t.id);
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (!slot || !repo || !t.branch) return null;
  const git = (...args: string[]) => run("git", ["-C", slot.path, ...args], { timeoutMs: 60_000 });
  if (git("status", "--porcelain", "--untracked-files=normal").stdout.trim())
    return "there are uncommitted changes: commit what belongs in the change, and remove the rest";
  // The ticket's own commits: not on the remote, and not on its base here (a trunk never pushed isn't its work).
  const settled = settledRefs(slot.path, repo.fetch_remote, t.base ?? repo.base);
  const mine = git("log", "--format=%h %s%n%b", `refs/heads/${t.branch}`, "--not", ...settled).stdout;
  if (/^Radar-WIP: true$/m.test(mine))
    return "the branch has Radar's WIP commits: fold them into real commits (git rebase -i, or reset --soft and commit)";
  // Work that lands locally opens no PR, so it has no draft to write (its prompt says so).
  const lands = landing(c.db, repo, t).land;
  const draft = mine.trim() && lands !== "local" ? readDraft(c.home, t.id) : null;
  if (mine.trim() && lands !== "local" && !draft)
    return `there are commits but no pull request draft: write it at ${draftPath(c.home, t.id)} (first line "# <title>")`;
  const badMedia = draft ? mediaProblem(draft.body, dirname(draftPath(c.home, t.id))) : null;
  if (badMedia)
    return `the pull request draft links to screenshots or recordings that can't go out (${badMedia}): fix or remove those links`;
  raiseRisk(
    c,
    t,
    git("log", "--name-only", "--format=", `refs/heads/${t.branch}`, "--not", ...settled)
      .stdout.split("\n")
      .filter(Boolean),
  );
  return null;
}

/** A change that touches a high-risk path is full risk, whatever it was filed as: the review gate goes deeper. */
function raiseRisk(c: Ctx, t: Ticket, files: string[]): void {
  const risky = riskyPaths([...new Set(files)]);
  if (risky.length && riskOf(c.db, t).risk !== "full") {
    setRisk(c.db, "radar", t.id, { risk: "full" });
    event(c.db, "radar", "risk_raised", t.id, { paths: risky.slice(0, 10) });
  }
}
