// `radar done <id>`: hand a ticket and its checkout back (src/conductor/handback.ts).
import { Type } from "typebox";
import { handBack } from "../../conductor/handback.ts";
import type { Outcome } from "../../conductor/worker.ts";
import { FINISH_TO, type FinishTo } from "../../tasks/finish.ts";
import { mustGet } from "../../tasks/tickets.ts";
import { bool, flag, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out, stopMessage } from "../output.ts";

export default defineCommand({
  name: "done",
  help: `radar done <id> [--handoff "..."] [--status review|done|todo|cancelled] [--outcome narrow|already-done|propose|blocked]
                              hand the ticket and its checkout back`,
  tool: {
    doc: "Hand your ticket and its checkout back when the work is done (or can't be): Radar reviews a code change, then lands it.",
    pos: ["id"],
    params: Type.Object({
      id: Type.String({ description: "The ticket's id (rd-…)." }),
      handoff: Type.Optional(Type.String({ description: "What you did, what's left and anything the next reader needs." })),
      status: Type.Optional(
        Type.Union([Type.Literal("review"), Type.Literal("done"), Type.Literal("todo"), Type.Literal("cancelled")], {
          description: "Where it goes; by default review for a ticket with a repository, else done.",
        }),
      ),
      outcome: Type.Optional(
        Type.Union([Type.Literal("narrow"), Type.Literal("already-done"), Type.Literal("propose"), Type.Literal("blocked")], {
          description: "Why it ends without the change asked for, when it does.",
        }),
      ),
    }),
  },
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "ticket id");
    const t = mustGet(c.db, id);
    // Code tickets go to review by default (someone looks at the branch); others to done.
    const to = (flag(a, "status") ?? (bool(a, "review") ? "review" : t.repo ? "review" : "done")) as FinishTo;
    if (!FINISH_TO.includes(to)) throw new UsageError(`--status is one of ${FINISH_TO.join(", ")}`);
    // A worker passes its own epoch; anyone else hands back the current run.
    const own = process.env.RADAR_TICKET === id && Boolean(process.env.RADAR_EPOCH);
    const remote = own ? process.env.RADAR_REMOTE_RUN || null : null;
    const handoff = flag(a, "handoff");
    const r = handBack(c, id, {
      to,
      ...(handoff !== undefined ? { handoff } : {}),
      outcome: (flag(a, "outcome") ?? null) as Outcome | null,
      own,
      ...(own ? { epoch: Number(process.env.RADAR_EPOCH) } : {}),
      remote,
      remoteFiles: remote ? (JSON.parse(process.env.RADAR_REMOTE_FILES ?? "[]") as string[]) : [],
    });
    switch (r.done) {
      case "moved":
        return out(`${id} is ${r.status}`);
      case "refused":
        throw new UsageError(r.why);
      case "pending":
        return out(
          `${id}: handed back. Radar reviews the change now (two reviewers, every finding verified); if something blocks, it comes back to you as a round. You can stop here.`,
        );
      case "asked":
        return out(stopMessage(c, id));
      case "finished":
        return out(`${id} is ${r.status}${r.outcome ? ` (${r.outcome})` : ""}${t.repo ? " (checkout returned to the pool)" : ""}`);
    }
  },
});
