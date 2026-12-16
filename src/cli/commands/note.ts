// `radar note <id> "<text>"`: append to the ticket's history and its context file (read by its next run).
import { Type } from "typebox";
import { local, nowMs } from "../../lib/time.ts";
import { appendContext } from "../../tasks/context.ts";
import { addNote, mustGet } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "note",
  text: { pos: 1 },
  help: 'radar note <id> "<text>"      append to the ticket\'s history and context file (read by its next run)',
  tool: {
    doc: "Add a note to a ticket's history and its context file, which its next run reads.",
    pos: ["id", "text"],
    params: Type.Object({
      id: Type.String({ description: "The ticket's id (rd-…)." }),
      text: Type.String({ description: "The note." }),
    }),
  },
  context: { proc: "cli" },
  run: (c, a) => {
    const t = mustGet(c.db, need(a.pos[0], "ticket id"));
    const text = need(a.pos.slice(1).join(" "), "note text");
    addNote(c.db, c.actor, t.id, text);
    appendContext(c.home, t, `Note (${c.actor}, ${local(nowMs()).slice(0, 16)})`, text);
    return out(`noted on ${t.id}`);
  },
});
