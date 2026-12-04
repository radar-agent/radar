// A review Radar drafted of a PR the person was asked to review, and posting it. Drafting is in src/prs/prs.ts
// (submitReview: it files an ask whose first option posts the draft); posting is here, below both prs.ts and the asks
// (src/inbox/asks.ts), because answering that ask is what posts it.
import { type Actor, type Db, event } from "../data/db.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import type { Forge } from "../forge/forge.ts";
import { nowMs } from "../lib/time.ts";

export class PrError extends Error {
  override name = "PrError";
}

export type ReviewDraft = {
  event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE";
  body: string;
  comments: { path: string; line: number; body: string }[];
};

/** Posts the stored draft (when the person picks "Post it as written" on its ask). */
export function postDraft(c: { db: Db; gh: Forge }, actor: Actor, key: string): string {
  const row = prs.get(c.db, key);
  if (!row) throw new PrError(`no PR ${key}`);
  const d = prItems.find(c.db, { pr: key, disposition: "draft" }, { order: [["at", "desc"]] });
  if (!d) throw new PrError(`no draft review for ${key}`);
  const url = c.gh.review(row.node_id as string, JSON.parse(d.note as string) as ReviewDraft);
  prItems.dispose(c.db, key, d.item, "fixed", url, nowMs());
  prItems.dispose(c.db, key, `reviewed:${d.item.slice("draft:".length)}`, "fixed", url, nowMs());
  event(c.db, actor, "pr_reviewed", row.ticket, { pr: key, url });
  return url;
}
