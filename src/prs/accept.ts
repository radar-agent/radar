// Accepting a worker's proposal (src/tasks/proposals.ts), with what a PR's step-back adds: the step-back is read-only,
// so a revised brief accepted with it is the PR's next round (queueRound), never the step-back's own.
import type { Actor, Db } from "../data/db.ts";
import * as prs from "../data/tables/prs.ts";
import { acceptProposal } from "../tasks/proposals.ts";
import { stepBackPr, type Ticket } from "../tasks/tickets.ts";
import { queueRound } from "./prs.ts";

export type Accepted = {
  ticket: Ticket;
  /** The PR a step-back was about. */
  pr: string | null;
  /** The round queued on `pr` on the revised brief. */
  round: Ticket | null;
  /** Why a revised brief queued no round. */
  noRound?: string;
};

export function acceptWithRound(db: Db, actor: Actor, id: string, why: string, brief?: string): Accepted {
  const ticket = acceptProposal(db, actor, id, why, brief);
  const pr = stepBackPr(ticket);
  const text = brief?.trim();
  if (!pr || !text) return { ticket, pr, round: null };
  const row = prs.get(db, pr);
  if (!row) return { ticket, pr, round: null, noRound: `${pr} isn't a PR Radar follows any more` };
  return { ticket, pr, round: queueRound(db, actor, row, text) };
}
