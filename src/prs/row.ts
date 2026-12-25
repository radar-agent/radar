// A followed PR's row: its last read (`prStatus`), and what every action on it shares: whether Radar may act on it
// (`ownPr`, `needPowers`), its id on the forge (`nodeOf`), its ledger of findings (`ledgerOf`), and a full read after
// Radar writes to it (`rereadAfterWrite`).
// Below the follower (src/prs/prs.ts) and the actions beside it (src/prs/rerequest.ts).

import type { Db } from "../data/db.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import type { PrSnap } from "../forge/forge.ts";
import type { Config } from "../lib/config.ts";
import type { Awaits, Item, Ledger } from "./findings.ts";
import { PrError } from "./review-draft.ts";

export type PrRow = prs.PrRow;
/** `items`: what a round would work on (`actionable`). `unworked`: open findings of kinds that don't start rounds on
 *  the PR (its shepherd triggers), shown and never worked. `asked`: the forge listed it as asking for the person's
 *  review at the last read (a request to them by name; GitHub drops it once they review). `awaits`: settled, waiting
 *  only on people's re-review or on the merge queue. `rereview`: reviewers whose requested changes are all addressed,
 *  and whether their review is requested again. `viewer`: Radar's account on the forge at that read. Absent on older
 *  stored reads. */
export type PrStatus = {
  snap: PrSnap;
  items: Item[];
  unworked?: Item[];
  settled: boolean;
  waiting: string;
  /** Why no round starts on its items now (a decision waited on, nothing beyond its base); unset: one may. */
  hold?: string;
  /** When it was last read; a read that found nothing changed moves only this. */
  readAt: number;
  /** The last run of its ticket that had ended when a full read last decided on its items (0: none). A decision
   *  made before a round ended is that round's to answer; a read that found nothing changed decides nothing. */
  decidedAfter?: number;
  asked?: boolean;
  awaits?: Awaits;
  rereview?: { reviewer: string; requested: boolean }[];
  /** The next poll reads it in full again, whether or not it changed. */
  readAgain?: boolean;
  viewer?: string;
};

export const prStatus = (r: PrRow): PrStatus | null => {
  const s = JSON.parse(r.status) as Partial<PrStatus>;
  return s.snap ? (s as PrStatus) : null;
};

/** Changing a PR (pushing, editing, replying, resolving, rerunning, closing) is only for PRs Radar works on: its own and
 * ones handed to it. A PR it was asked to review isn't one: the reviewer says everything in its review. */
export function ownPr(row: PrRow): void {
  if (row.kind !== "ours")
    throw new PrError(
      `${row.key} is someone else's PR under review: put it in your review (radar pr review), or the person can hand it to Radar with radar pr takeover`,
    );
}

export function needPowers(cfg: Pick<Config, "prPowers">, want: "push" | "reply"): void {
  if (cfg.prPowers === "none" || (want === "reply" && cfg.prPowers === "push"))
    throw new PrError(
      `Radar isn't allowed to ${want === "push" ? "push to" : "reply on"} PRs (prPowers is ${cfg.prPowers}): describe it in your handoff and the person will do it`,
    );
}

export const nodeOf = (row: PrRow) => {
  if (!row.node_id) throw new PrError(`${row.key}: Radar hasn't read it yet (radar pr sync)`);
  return row.node_id;
};

/** After Radar writes to a PR (a reply, a resolved thread, a comment, a review), its next read is a full one: the forge
 *  doesn't always move what the cheap read compares (resolving a thread leaves GitHub's updatedAt alone), and the
 *  stage and waiting text must show the write. */
export function rereadAfterWrite(db: Db, key: string): void {
  prs.patch(db, key, { fingerprint: null });
}

/** What became of each finding on the PR handed to rounds, by item key. */
export const ledgerOf = (db: Db, pr: string): Ledger =>
  new Map((prItems.list(db, { pr }) as Pick<prItems.PrItemRow, "item" | "rounds" | "disposition">[]).map((r) => [r.item, r]));
