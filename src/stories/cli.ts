// `radar story rewrite <ticket> | --due`: the story writer (writer.ts), now for one ticket, or for every story that's
// ready (what the conductor's `stories` tab runs; module.ts).
import { Type } from "typebox";
import { bool, UsageError } from "../cli/args.ts";
import { type Command, defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import { nowMs } from "../lib/time.ts";
import { mustGet } from "../tasks/tickets.ts";
import { type Rewritten, rewriteStory, writeDue } from "./writer.ts";

const said = (r: Rewritten) =>
  `${r.ticket}: ${r.sections.length ? `rewrote ${r.sections.join(", ")}` : "already read as it should"} (${r.changed})`;

const storyRewrite = defineCommand({
  name: "story rewrite",
  group: "tickets",
  flags: ["due"],
  help: [
    "radar story rewrite <id>       rewrite its story now from its whole record, so it reads as one current account (Radar does this when the picture changes)",
    "radar story rewrite --due      every story that's ready (what the conductor's stories tab runs)",
  ],
  tool: {
    doc: "Rewrite a ticket's story now from its whole record (its sections, requirements, brief, notes, hand-back and pull request), so its description reads as one current account of the work. Costs one model run.",
    pos: ["id"],
    params: Type.Object({ id: Type.String({ description: "The ticket's id (rd-…)." }) }),
  },
  context: { proc: "stories", console: "info" },
  run: (c, a) => {
    const ac = { db: c.db, home: c.home, cfg: c.cfg, log: c.log };
    if (bool(a, "due")) {
      let status: "ok" | "error" = "ok";
      try {
        const r = writeDue(ac);
        if (r.failed.length) status = "error";
        return out(
          [
            ...r.written.map(said),
            ...r.failed.map((f) => `${f.ticket}: couldn't rewrite it: ${f.why}`),
            r.written.length || r.failed.length ? "" : "No story is ready to rewrite.",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } finally {
        jobRuns.insert(c.db, { job: "stories", at: nowMs(), status, note: "finished" });
      }
    }
    const id = a.pos[0];
    if (!id) throw new UsageError("radar story rewrite <id> | --due");
    return out(said(rewriteStory(ac, mustGet(c.db, id).id)));
  },
});

export const STORY_COMMANDS: Command[] = [storyRewrite];
