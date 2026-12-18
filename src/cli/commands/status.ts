// `radar status <id> <status>`: move a ticket (the ticket resource's patch); a running one's worker is asked to stop.
import { perform, type Record_ } from "../../resources/registry.ts";
import { STATUSES } from "../../tasks/tickets.ts";
import { flag, need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out, stopMessage } from "../output.ts";

export default defineCommand({
  name: "status",
  help: [
    `radar status <id> <status> [--why "…"]   ${STATUSES.join(" | ")}; --why with backlog: what it waits on; with done or cancelled: why it closed`,
    "radar status <id> todo        stop a running worker: its ticket goes back in the queue",
    'radar status <id> done --unshipped "…"   close it though its own commits never shipped: say where its work went',
  ],
  context: { proc: "cli", console: "info" },
  text: { flags: ["unshipped"] },
  run: (c, a) => {
    const id = need(a.pos[0], "ticket id");
    const to = need(a.pos[1], "status");
    const why = flag(a, "why");
    const closing = to === "done" || to === "cancelled";
    const unshipped = flag(a, "unshipped");
    if (unshipped !== undefined && to !== "done") throw new UsageError("--unshipped goes with done");
    if (why !== undefined && to !== "backlog" && !closing)
      throw new UsageError("--why goes with backlog (what it waits on), or done or cancelled (why it closed)");
    const t = perform(c, "ticket", "patch", {
      id,
      input: {
        status: to,
        ...(why !== undefined ? (closing ? { close_why: why } : { backlog_why: why }) : {}),
        ...(unshipped !== undefined ? { unshipped } : {}),
      },
    }) as Record_;
    // A running ticket's worker was asked to stop: wait for it to save its work and hand the ticket on.
    if (t.status === "in_progress" && to !== "in_progress") return out(stopMessage(c, id));
    return out(`${t.id} is ${t.status}`);
  },
});
