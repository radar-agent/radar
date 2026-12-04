// Breaking a rule on purpose, with reason. Rules serve the person's interests; an agent that can tell when following
// one would make things worse, does the better thing, and says so is worth more than one that obeys blindly. Each
// departure is recorded (which rule, why, on which ticket), the lead hears about it, and a rule that keeps being
// departed from is flagged: it probably needs rewording, or an exception written into it.
import { type Actor, type Db, event } from "../data/db.ts";
import { type Departed, oftenDeparted as departedOften, ruleStanding } from "../data/queries/memory.ts";
import { MemoryError } from "./notes.ts";

export function departRule(db: Db, actor: Actor, id: string, why: string, ticket: string | null): { id: string; statement: string } {
  if (!why.trim())
    throw new MemoryError("say why breaking it serves the person better here (--why): that's what makes it judgement, not drift");
  const r = ruleStanding(db, id);
  if (!r) throw new MemoryError(`no rule ${id}`);
  if (r.status !== "accepted") throw new MemoryError(`${id} isn't an accepted rule (it's ${r.status})`);
  event(db, actor, "rule_departed", ticket, { rule: id, why: why.trim().slice(0, 600) });
  return r;
}

/** Rules departed from at least `min` times since `since`: candidates for rewording. */
export function oftenDeparted(db: Db, since: number, min = 3): Departed[] {
  return departedOften(db, since, min);
}
