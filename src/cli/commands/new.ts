// `radar new "<title>"`: file a ticket (the ticket resource's create, src/resources/).

import { readFileSync } from "node:fs";
import { Type } from "typebox";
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
  tool: {
    doc: "File a ticket. From a worker it's a proposal its lead (today, Radar) queues or not.",
    pos: ["title"],
    params: Type.Object({
      title: Type.String(),
      brief: Type.Optional(Type.String({ description: "What to do and why, for whoever picks it up." })),
      repo: Type.Optional(Type.String({ description: "The repository it's in, by Radar's name for it." })),
      type: Type.Optional(Type.Union(["task", "bug", "epic", "chore"].map((k) => Type.Literal(k)))),
      priority: Type.Optional(Type.Integer({ minimum: 0, maximum: 4, description: "0 is most urgent." })),
      accept: Type.Optional(Type.Array(Type.String({ description: "One acceptance criterion." }))),
      blocked_by: Type.Optional(Type.Array(Type.String({ description: "A ticket it waits on." }))),
      parent: Type.Optional(Type.String({ description: "Its parent ticket." })),
      backlog: Type.Optional(Type.Boolean({ description: "Park it in the backlog; give why." })),
      why: Type.Optional(Type.String({ description: "With backlog: what it waits on." })),
    }),
  },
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
