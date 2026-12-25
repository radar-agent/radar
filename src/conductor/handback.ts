// Handing a ticket back (`radar done`): a worker's own hand-back, checked (its code committed, no WIP commits, a PR
// draft, every blocking finding answered) and sent through the review gate; or someone else's, which asks the run
// working on it to stop and hand it on. A run that wrote its `radar done` in its final message instead of running it
// is handed back from there, the same way (handBackFromReply).
import { dirname } from "node:path";
import { type Db, event } from "../data/db.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { mediaProblem } from "../forge/media.ts";
import { type Args, bool, flag, parse } from "../lib/argv.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { run } from "../lib/run.ts";
import { words } from "../policy/shell.ts";
import { slotOfTicket } from "../pool/pool.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { unshipped } from "../pool/ship.ts";
import { settledRefs } from "../prs/prs.ts";
import { headAddsNothing, noteSuperseded } from "../prs/superseded.ts";
import { perform, type Record_ } from "../resources/registry.ts";
import { openFindings } from "../review/gate.ts";
import { FINISH_TO, type FinishTo, finish, handBackClaimed } from "../tasks/finish.ts";
import { applyPlan, isPlanPass, planKey, planProblem } from "../tasks/planpass.ts";
import { draftPath, readDraft } from "../tasks/pr-draft.ts";
import { riskOf, riskyPaths, setRisk } from "../tasks/risk.ts";
import { isGated, STAGE, stageOf } from "../tasks/stages.ts";
import { mustGet, type Ticket } from "../tasks/tickets.ts";

type Ctx = { db: Db; home: Home; cfg: Config; log: Logger; actor: string };

/** How a worker's run can end, beyond its status (`radar done --outcome`). */
export const OUTCOMES = ["proceed", "narrow", "already-done", "propose", "blocked"] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** Outcomes the lead decides on before anything else happens (it checks them against the code, and journals it). */
export const LEAD_DECIDES: Outcome[] = ["already-done", "propose"];

/** The flags `radar done` reads. */
export const DONE_FLAGS = ["handoff", "status", "outcome", "review"] as const;

/** What `radar done <id> …` asks for. */
export type DoneRequest = { id: string; to: FinishTo; handoff?: string; outcome: Outcome | null };

/** What the words after `radar done` ask for, or why they ask for nothing: the command's own reading of them. By
 *  default a ticket with a repository goes to review (someone looks at the branch), any other to done. */
export function doneRequest(db: Db, a: Args): DoneRequest | { why: string } {
  const id = a.pos[0];
  if (!id) return { why: "missing ticket id" };
  const t = mustGet(db, id);
  const to = (flag(a, "status") ?? (bool(a, "review") ? "review" : t.repo ? "review" : "done")) as FinishTo;
  if (!FINISH_TO.includes(to)) return { why: `--status is one of ${FINISH_TO.join(", ")}` };
  const outcome = (flag(a, "outcome") ?? null) as Outcome | null;
  if (outcome && !OUTCOMES.includes(outcome)) return { why: `--outcome is one of ${OUTCOMES.join(", ")}` };
  const handoff = flag(a, "handoff");
  return { id, to, outcome, ...(handoff !== undefined ? { handoff } : {}) };
}

/** What a hand-back did. `refused`: why the worker's code isn't ready (the CLI shows it as a usage error). */
export type HandBack =
  | { done: "moved"; status: string }
  | { done: "refused"; why: string }
  | { done: "pending" }
  | { done: "asked" }
  | { done: "finished"; status: string; outcome: Outcome | null };

/** Hands `id` back to `to`. `own`: the caller is the run working on it (RADAR_TICKET and RADAR_EPOCH); `remote`: that
 *  run is on another machine (its node checked the checkout and pushed the branch, and sent the files it touched);
 *  `cwd`: the checkout of its branch to check, when it isn't the ticket's slot. */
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
    cwd?: string | null;
  },
): HandBack {
  const t = mustGet(c.db, id);
  if (t.status !== "in_progress" || !t.claimed_by) {
    const s = perform(c, "ticket", "patch", { id, input: { status: o.to, ...(o.handoff ? { handoff: o.handoff } : {}) } }) as Record_;
    return { done: "moved", status: String(s.status) };
  }
  const { own, remote, outcome } = o;
  if (outcome && !OUTCOMES.includes(outcome)) return { done: "refused", why: `--outcome is one of ${OUTCOMES.join(", ")}` };
  // A worker passes its own epoch; a human overrides with the current one.
  const epoch = own ? (o.epoch as number) : t.claim_epoch;
  // Done means its work shipped (src/pool/ship.ts): a worker's own finished work with commits that haven't goes
  // through the review gate as a plain hand-back would, which opens its PR or lands it. Anyone else's goes to review
  // (finish).
  const ships = own && o.to === "done" && !(outcome && LEAD_DECIDES.includes(outcome)) && !remote && unshipped(c.db, t);
  if (ships) event(c.db, c.actor, "unshipped_to_review", id, { epoch, commits: ships.commits.length, land: ships.land });
  const to: FinishTo = ships ? "review" : o.to;
  if (own && to === "review" && !(outcome && LEAD_DECIDES.includes(outcome))) {
    if (remote) raiseRisk(c, t, o.remoteFiles);
    const problem = remote ? null : handBackProblem(c, t, o.cwd);
    if (problem) return { done: "refused", why: `not ready to hand back: ${problem}` };
    const open = openFindings(c.db, id);
    if (open.length)
      return {
        done: "refused",
        why: `record what you did about each blocking finding first (radar finding <id> fixed|refuted|filed|duplicate --why "…"): ${open.map((f) => `${f.id} ${f.path}:${f.line ?? ""}`).join(", ")}`,
      };
    // Code goes through the gate before the person sees it: the worker reviews it once the agent has exited.
    if (gated(c, t, remote ?? o.cwd)) {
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
  // An outcome beyond proceeding (a proposal, a block, a narrowed scope) is for the lead to decide.
  const decide = Boolean(outcome && outcome !== "proceed");
  const after = finish(c, c.actor, id, epoch, to, { handoff: o.handoff, decide });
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
 *  (src/tasks/stages.ts): a ticket's own build, its rounds on its own PR included. `elsewhere`: the code is somewhere
 *  other than the ticket's slot (the machine it ran on, or a checkout of its branch). */
function gated(c: Ctx, t: Ticket, elsewhere?: string | null): boolean {
  if (c.cfg.gate !== "on" || !t.repo || !t.branch || !(slotOfTicket(c.db, t.id) || elsewhere)) return false;
  return isGated(stageOf(t));
}

/** Why a worker's code isn't ready for the person yet: uncommitted changes, Radar WIP commits, or commits with no
 * pull request draft, in `cwd` (by default the ticket's slot). Null when it's ready (or there's no checkout or no new
 * commits to judge). */
export function handBackProblem(c: Ctx, t: Ticket, cwd?: string | null): string | null {
  const path = cwd || slotOfTicket(c.db, t.id)?.path;
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (!path || !repo || !t.branch) return null;
  const git = (...args: string[]) => run("git", ["-C", path, ...args], { timeoutMs: 60_000 });
  if (git("status", "--porcelain", "--untracked-files=normal").stdout.trim())
    return "there are uncommitted changes: commit what belongs in the change, and remove the rest";
  // The ticket's own commits: not on the remote, and not on its base here (a trunk never pushed isn't its work).
  const settled = settledRefs(path, repo.fetch_remote, t.base ?? repo.base);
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

/** What follows `radar done` when it's a command, not a mention of it in a sentence: a ticket's id, a flag, or a
 *  variable. */
const TAKES = /^(?:[ \t]|\\\n)+["']?(?:rd-|--[a-z]|\$)/;

/** The `radar done` an agent wrote in `reply` (its final message) instead of running it, read the way the command
 *  reads its words: null when there's none, else the one command for ticket `id`, or why there isn't exactly one Radar
 *  can apply (several, another ticket's, words or flags the command doesn't take, or anything that needs a shell: an
 *  expansion, a redirect, another command chained to it). One that names no ticket is for the run's own. Identical
 *  copies count once, and a mention with nothing to run ("I couldn't run `radar done`") doesn't count. */
export function doneInReply(reply: string, id: string): { command: string; args: Args } | { why: string } | null {
  const found = new Map<string, { command: string; args: Args } | { why: string }>();
  let end = 0;
  for (const m of reply.matchAll(/(?<![\w.-])(?:[^\s`'"]*\/)?radar[ \t]+done(?![\w-])/g)) {
    if (m.index < end) continue; // inside the command before it (its handoff naming `radar done`)
    if (!TAKES.test(reply.slice(m.index + m[0].length))) continue;
    const read = commandAt(reply, m.index);
    end = read.end;
    found.set("why" in read ? `${m.index}` : read.command, "why" in read ? read : checkDone(read.command, id));
  }
  if (found.size > 1) return { why: `it has ${found.size} \`radar done\` commands, not one` };
  return [...found.values()][0] ?? null;
}

/** One `radar done` command read from its words, for ticket `id`. */
function checkDone(command: string, id: string): { command: string; args: Args } | { why: string } {
  const args = parse(words(command).slice(2));
  if (!args.pos.length) args.pos.push(id);
  const [named, ...extra] = args.pos;
  if (named !== id) return { why: `it's for ${named}, not ${id}` };
  if (extra.length) return { why: `it has words \`radar done\` doesn't take (${extra.join(" ").slice(0, 80)}): a handoff without quotes?` };
  const unknown = [...args.flags.keys()].filter((k) => !(DONE_FLAGS as readonly string[]).includes(k));
  if (unknown.length) return { why: `\`radar done\` doesn't take ${unknown.map((k) => `--${k}`).join(", ")}` };
  return { command, args };
}

/** The shell command that starts at `at` in `text`, up to where a shell ends it (a newline or a closing backtick
 *  outside quotes, a `\` line break joined), or why only a shell could run it; `end`: where it ends. */
function commandAt(text: string, at: number): ({ command: string } | { why: string }) & { end: number } {
  const before = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
  let why = /(&&|\|\||[;|&]|\$\(|\$\{)\s*`?\s*$/.test(before) ? "another command is chained before it" : "";
  const fail = (w: string) => {
    why ||= w;
  };
  let out = "";
  let quote: string | null = null;
  let i = at;
  for (; i < text.length; i++) {
    const ch = text[i] as string;
    const next = text[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      out += ch;
      continue;
    }
    if (ch === "\\") {
      out += next === "\n" && !quote ? " " : ch + next;
      i++;
      continue;
    }
    if (ch === "$" && /[([{A-Za-z_0-9?@*#!$-]/.test(next)) fail("it needs a shell to expand `$…`");
    if (quote === '"') {
      if (ch === "`") fail("it needs a shell to run what's in backticks");
      if (ch === '"') quote = null;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\n" || ch === "`") break;
    else if (";&|".includes(ch)) fail("another command is chained to it");
    else if ("<>".includes(ch)) fail("it redirects its input or output");
    out += ch;
  }
  if (quote) fail("a quote in it never closes");
  return why ? { why, end: i } : { command: out.trim(), end: i };
}

/** What the final message of a run with no shell asks for: the `radar done` it wrote (`asked`) when that holds its
 *  report, else the whole message as the handoff, to where a plain `radar done` would put the ticket. */
function replyRequest(db: Db, id: string, reply: string, asked: DoneRequest | { why: string } | null): DoneRequest | { why: string } {
  const plain = asked && !("why" in asked) ? asked : doneRequest(db, { pos: [id], flags: new Map() });
  if ("why" in plain) return plain;
  const inside = plain.handoff?.length ?? 0;
  return inside * 2 >= reply.length ? plain : { ...plain, handoff: reply };
}

/** Hands back a run that ended without doing so itself but wrote its `radar done` in its final message (`reply`):
 *  applied as the run's own `radar done`, with the same checks and the review gate after, and marked in the ticket's
 *  history (`handback_from_reply`). `cwd`: a checkout of the run's branch. Null when the reply holds no `radar done`;
 *  `why` when it holds one Radar doesn't apply. Never runs anything else the reply says. `noShell`: the run's role has
 *  no shell to run `radar done` in, so its final message is its hand-back, kept whole. */
export function handBackFromReply(
  c: Ctx,
  id: string,
  epoch: number,
  reply: string,
  cwd: string | null,
  o: { noShell?: boolean } = {},
): { applied: true; result: HandBack } | { applied: false; why: string } | null {
  const said = doneInReply(reply, id);
  const command = said && "command" in said ? said.command.slice(0, 2000) : undefined;
  const asked = said && ("why" in said ? said : doneRequest(c.db, said.args));
  const req = o.noShell && reply.trim() ? replyRequest(c.db, id, reply.trim(), asked) : asked;
  if (!req) return null;
  const note = (applied: boolean, why?: string) =>
    event(c.db, c.actor, "handback_from_reply", id, { epoch, applied, ...(command ? { command } : {}), ...(why ? { why } : {}) });
  if ("why" in req) {
    note(false, req.why);
    return { applied: false, why: req.why };
  }
  let result: HandBack;
  try {
    result = handBack(c, id, {
      to: req.to,
      ...(req.handoff !== undefined ? { handoff: req.handoff } : {}),
      outcome: req.outcome,
      own: true,
      epoch,
      remote: null,
      remoteFiles: [],
      cwd,
    });
  } catch (e) {
    result = { done: "refused", why: (e as Error).message };
  }
  if (result.done === "refused") {
    note(false, result.why);
    return { applied: false, why: result.why };
  }
  note(true);
  return { applied: true, result };
}
