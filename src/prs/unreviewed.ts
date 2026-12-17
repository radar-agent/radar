// Other people's PRs that nobody is reviewing: Radar can request the person's review on one, which puts it on their
// list on the forge and, from the next read, gets it a drafted review like any PR that asks for theirs (prReviews).
// With `prUnreviewed` at `request` the follower does it by itself (`requestUnreviewed`); `radar pr request-review` lists
// them and asks by hand (`requestMine`). `whyNot` is the one rule for both: a pr-reviewer runs the PR's code on this
// machine, so a stranger's PR is never asked about, only one whose author has standing in the repo.

import { type Actor, type Db, event } from "../data/db.ts";
import { lastSettingChange } from "../data/queries/conductor.ts";
import { reviewAsked } from "../data/queries/prs.ts";
import * as prs from "../data/tables/prs.ts";
import { type Forge, ForgeError, type OthersPr, type PrRef, prKey } from "../forge/forge.ts";
import type { Config } from "../lib/config.ts";
import type { Logger } from "../lib/log.ts";
import { iso, nowMs } from "../lib/time.ts";
import { isLead } from "../tasks/tickets.ts";
import { isBot } from "./findings.ts";
import { PrError } from "./review-draft.ts";
import { needPowers, rereadAfterWrite } from "./row.ts";

type Ctx = { db: Db; gh: Forge; log?: Logger };

/** How long a new PR is left alone, so its author can name a reviewer first. */
export const SETTLE_MS = 15 * 60_000;
/** The oldest PR the follower asks about by itself. */
export const RECENT_MS = 7 * 86_400_000;

const bot = (a: { login: string; bot?: boolean }) => !!a.bot || isBot(a.login);

/** Why the person's review isn't to be requested on this PR, or null when it can be: someone with standing in the repo
 *  wrote it, it's ready for review, and no person is on it yet (apps don't count). */
export function whyNot(db: Db, p: OthersPr): string | null {
  if (p.author.login === p.viewer) return "it's your own";
  if (bot(p.author)) return `a bot (${p.author.login}) opened it`;
  if (!p.trusted) return `${p.author.login} has no standing in the repo, and a review runs the PR's code on this machine`;
  if (p.isDraft) return "it's a draft";
  if (p.reviewers.some((r) => r.login === p.viewer)) return "your review is already requested or given";
  const people = p.reviewers.filter((r) => !bot(r)).map((r) => r.login);
  if (people.length) return `${people.join(", ")} ${people.length > 1 ? "are" : "is"} already on it`;
  if (prs.get(db, prKey(p))?.kind === "ours") return "Radar works on it (radar pr drop it first, to review it instead)";
  return null;
}

/** Other people's open PRs in these repos that nobody is reviewing, newest first. */
export const unreviewed = (c: Pick<Ctx, "db" | "gh">, repos: string[]): OthersPr[] =>
  (c.gh.othersPrs?.(repos) ?? []).filter((p) => whyNot(c.db, p) === null);

/** Requests the person's review on the forge, and records it (or the forge's refusal). */
function ask(c: Ctx, actor: Actor, p: OthersPr, by?: Actor): void {
  const what = { pr: prKey(p), url: p.url, title: p.title, author: p.author.login, ...(by ? { by } : {}) };
  try {
    if (!c.gh.requestReview) throw new ForgeError(`${c.gh.host} can't request a review from Radar`);
    c.gh.requestReview({ owner: p.owner, name: p.name, number: p.number }, [p.viewer]);
  } catch (e) {
    const why = (e as Error).message.slice(0, 300);
    event(c.db, actor, "pr_review_request_failed", null, { ...what, why });
    throw new PrError(`couldn't request your review on ${what.pr}: ${why}`);
  }
  event(c.db, actor, "pr_review_requested", null, what);
}

/** `radar pr request-review <pr>`: the lead's or the person's. */
export function requestMine(c: Ctx, actor: Actor, pr: PrRef): OthersPr {
  if (actor.startsWith("agent:") && !isLead(actor)) throw new PrError("requesting the person's review is the lead's or the person's");
  const key = prKey(pr).toLowerCase();
  const p = c.gh.othersPrs?.([`${pr.owner}/${pr.name}`])?.find((x) => prKey(x).toLowerCase() === key);
  if (!p) throw new PrError(`${prKey(pr)} isn't an open, ready PR someone else wrote, as far as ${c.gh.host} says`);
  const no = whyNot(c.db, p);
  if (no) throw new PrError(`not requesting your review on ${prKey(p)}: ${no}`);
  ask(c, actor, p, actor);
  return p;
}

/** `radar pr request-review <pr> <login>`: someone else's review, on any open PR in Radar's repos, Radar's own included.
 *  Within prPowers (push-reply), like a comment: it notifies them. */
export function requestFrom(c: Ctx & { cfg: Pick<Config, "prPowers"> }, actor: Actor, pr: PrRef, login: string): void {
  if (actor.startsWith("agent:") && !isLead(actor)) throw new PrError("requesting a review is the lead's or the person's");
  needPowers(c.cfg, "reply");
  const forge = c.gh.forRepo?.(pr.owner, pr.name) ?? c.gh;
  const state = forge.prState(pr);
  if (state !== "OPEN") throw new PrError(`${prKey(pr)} ${state ? `is ${state.toLowerCase()}` : `isn't a PR on ${forge.host}`}`);
  const what = { pr: prKey(pr), reviewer: login, by: actor };
  try {
    if (!forge.requestReview) throw new ForgeError(`${forge.host} can't request a review from Radar`);
    forge.requestReview(pr, [login]);
  } catch (e) {
    const why = (e as Error).message.slice(0, 300);
    event(c.db, actor, "pr_review_request_failed", null, { ...what, why });
    throw new PrError(`couldn't request ${login}'s review on ${what.pr}: ${why}`);
  }
  rereadAfterWrite(c.db, what.pr);
  event(c.db, actor, "pr_review_requested", null, what);
}

/** The follower's part, after a read: each unreviewed PR opened since the setting was switched on (and within
 *  RECENT_MS), once it has had SETTLE_MS, and once ever: a person who takes themselves off isn't put back, and a
 *  refusal isn't retried. Returns the PRs asked about. A list that can't be read is logged, and tried at the next. */
export function requestUnreviewed(c: Ctx & { cfg: Pick<Config, "prUnreviewed"> }, actor: Actor, repos: string[]): string[] {
  if (c.cfg.prUnreviewed !== "request" || !repos.length || !c.gh.othersPrs) return [];
  const now = nowMs();
  const since = Math.max(now - RECENT_MS, lastSettingChange(c.db, "prUnreviewed")?.at ?? 0);
  const asked: string[] = [];
  try {
    for (const p of c.gh.othersPrs(repos, { since: iso(since) })) {
      const opened = Temporal.Instant.from(p.createdAt).epochMilliseconds;
      if (opened < since || opened > now - SETTLE_MS) continue;
      // A PR Radar already knows was asked about, by it or by someone else.
      if (prs.get(c.db, prKey(p)) || reviewAsked(c.db, prKey(p)) || whyNot(c.db, p)) continue;
      try {
        ask(c, actor, p);
        asked.push(prKey(p));
      } catch (e) {
        c.log?.warn("pr.review_request_failed", (e as Error).message);
      }
    }
  } catch (e) {
    c.log?.warn("pr.unreviewed_failed", (e as Error).message.slice(0, 300));
  }
  return asked;
}
