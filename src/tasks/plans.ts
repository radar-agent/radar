// Plans filed before work runs: a read-only pass on a frontier model (the plan stage) that writes the spec a ticket is
// then carried out from, and blocks it until it lands. One machinery for every reason to plan first: code bound for a
// small model (src/conductor/small.ts), and work no configuration clears (the fit module, which also files a split
// this way: a plan whose spec is chunks).

import { type Db, event } from "../data/db.ts";
import { STAGE } from "./stages.ts";
import { createTicket, relate, type Ticket } from "./tickets.ts";

/** What a small model's plan is for, in the planner's brief: the default purpose. */
const SMALL_PURPOSE = (t: Pick<Ticket, "id" | "title">) =>
  `Plan ${t.id} ("${t.title}") for a small model to carry out. It runs on a small model next, which follows a spec well and judges scope poorly, so the spec makes every judgement call for it.`;

/** Files the plan for `t`, which blocks it: a read-only pass on a frontier model. `purpose` opens its brief (by
 *  default, planning for a small model); `labels` replace `plan` and `ticket:<id>`, which mark a spec for `t` (a split
 *  is labelled otherwise, since its spec isn't `t`'s); `blockedBy` are tickets the plan waits on (research). Returns
 *  the plan's id. */
export function filePlan(
  db: Db,
  t: Ticket,
  o: { purpose?: string; title?: string; labels?: string[]; blockedBy?: string[]; extra?: string } = {},
): string {
  const p = createTicket(db, "radar", {
    title: (o.title ?? `Plan: ${t.title}`).slice(0, 120),
    repo: t.repo,
    stage: STAGE.plan,
    base: t.branch ?? t.base ?? undefined,
    priority: t.priority,
    labels: o.labels ?? ["plan", `ticket:${t.id}`],
    status: "todo",
    blockedBy: o.blockedBy,
    brief: [
      o.purpose ?? SMALL_PURPOSE(t),
      "",
      `Its brief:\n${t.brief || "(none)"}`,
      t.acceptance.length ? `\nAcceptance:\n${t.acceptance.map((x) => `- ${x.text}`).join("\n")}` : "",
      t.handoff ? `\nIts latest handoff:\n${t.handoff}` : "",
      o.extra ? `\n${o.extra}` : "",
    ].join("\n"),
  });
  relate(db, "radar", p.id, t.id, "blocks");
  event(db, "radar", "plan_filed", t.id, { plan: p.id });
  return p.id;
}
