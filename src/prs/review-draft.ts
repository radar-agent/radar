// A review Radar drafted of a PR the person was asked to review, and posting it. Drafting is in src/prs/prs.ts
// (submitReview: it files an ask whose first option posts the draft); posting is here, below both prs.ts and the asks
// (src/inbox/asks.ts), because answering that ask is what posts it.
import { type Actor, type Db, event } from "../data/db.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import type { Forge } from "../forge/forge.ts";
import { attachMedia, MediaError, mediaProblem, stageMedia } from "../forge/media.ts";
import { nowMs } from "../lib/time.ts";

export class PrError extends Error {
  override name = "PrError";
}

export type ReviewDraft = {
  event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE";
  body: string;
  comments: { path: string; line: number; body: string }[];
};

const texts = (r: ReviewDraft) => [r.body, ...r.comments.map((c) => c.body)];

/** The review with its local screenshots and recordings hosted on the PR's repo (src/forge/media.ts). Every file is
 *  checked before any is uploaded. */
export function reviewWithMedia(
  gh: Pick<Forge, "attach">,
  repo: { owner: string; name: string },
  r: ReviewDraft,
  base: string,
): ReviewDraft {
  const bad = mediaProblem(texts(r).join("\n\n"), base);
  if (bad) throw new MediaError(bad);
  const host = (t: string) => attachMedia(gh, repo, t, base);
  return { ...r, body: host(r.body), comments: r.comments.map((c) => ({ ...c, body: host(c.body) })) };
}

/** The review with its local media copied into `dir`, for a draft that waits on the person. */
export function stageReview(r: ReviewDraft, base: string, dir: string): ReviewDraft {
  const bad = mediaProblem(texts(r).join("\n\n"), base);
  if (bad) throw new MediaError(bad);
  return { ...r, body: stageMedia(r.body, base, dir), comments: r.comments.map((c) => ({ ...c, body: stageMedia(c.body, base, dir) })) };
}

/** Posts the stored draft (when the person picks "Post it as written" on its ask): the one drafted at `head`, the head
 *  its ask was about, else the newest. */
export function postDraft(c: { db: Db; gh: Forge }, actor: Actor, key: string, head?: string): string {
  const row = prs.get(c.db, key);
  if (!row) throw new PrError(`no PR ${key}`);
  const d = head
    ? prItems.find(c.db, { pr: key, item: `draft:${head}`, disposition: "draft" })
    : prItems.find(c.db, { pr: key, disposition: "draft" }, { order: [["at", "desc"]] });
  if (!d) throw new PrError(`no draft review for ${key}${head ? ` at ${head.slice(0, 10)}` : ""}`);
  // A stored draft's media links are absolute (stageReview), so where this runs doesn't matter.
  const r = reviewWithMedia(c.gh, row, JSON.parse(d.note as string) as ReviewDraft, "/");
  const url = c.gh.review(row.node_id as string, r);
  prs.patch(c.db, key, { fingerprint: null });
  prItems.dispose(c.db, key, d.item, "fixed", url, nowMs());
  prItems.dispose(c.db, key, `reviewed:${d.item.slice("draft:".length)}`, "fixed", url, nowMs());
  event(c.db, actor, "pr_reviewed", row.ticket, { pr: key, url });
  return url;
}
