// `radar new "<title>"`: file a ticket (the ticket resource's create, src/resources/).
import { readFileSync } from "node:fs";
import { perform, type Record_ } from "../../resources/registry.ts";
import { bool, flag, flags, need, pickFlags } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "new",
  help: [
    `radar new "<title>" [--repo R] [--priority 0-4] [--type task|bug|epic|chore] [--brief "..."]
          [--accept "..."]... [--blocked-by id,id] [--parent id] [--discovered-from id]
          [--backlog --why "…"] [--context file.md]
                              it goes in todo and starts once its blockers are done; --backlog parks it, saying
                              what it waits on (the lead must give --why)`,
    'radar new … [--risk full] [--effort high|xhigh --why "…"]   risk and effort (full risk: high effort at least; never max)',
    "radar new … [--base <trunk>] [--land local|pr]   work from a local trunk and land back on it: never pushed, no PR (radar land)",
    "radar new … --stream <name>   put a ticket in a stream by hand",
  ],
  context: { proc: "cli" },
  run: (c, a) => {
    const input: Record_ = {
      title: need(a.pos.join(" "), "title"),
      ...pickFlags(a, [
        "type",
        "priority",
        "repo",
        "base",
        "land",
        "stream",
        "model",
        "role",
        "brief",
        "assignee",
        "parent",
        "risk",
        "effort",
      ]),
      // --why says why the effort was raised, or (with --backlog) why it waits in backlog: the lead must give that one.
      ...(flag(a, "why") && (a.flags.has("effort") || !bool(a, "backlog")) ? { effort_why: flag(a, "why") } : {}),
      ...(bool(a, "backlog") ? { status: "backlog", ...(flag(a, "why") ? { backlog_why: flag(a, "why") } : {}) } : {}),
      ...(a.flags.get("accept")
        ? { acceptance: JSON.stringify((a.flags.get("accept") ?? []).map((text) => ({ text, done: false }))) }
        : {}),
      ...(flags(a, "label").length ? { labels: flags(a, "label").join(",") } : {}),
      ...(flags(a, "blocked-by").length ? { blocked_by: flags(a, "blocked-by").join(",") } : {}),
      ...((flag(a, "discovered-from") ?? process.env.RADAR_TICKET)
        ? { discovered_from: flag(a, "discovered-from") ?? process.env.RADAR_TICKET }
        : {}),
      ...(flag(a, "context") ? { context: readFileSync(flag(a, "context") as string, "utf8") } : {}),
    };
    const t = perform(c, "ticket", "create", { input }) as Record_;
    c.log.info("ticket.new", `${t.id} ${t.title}`, { task: String(t.id) });
    return out(String(t.id));
  },
});
