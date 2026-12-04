// `radar note <id> "<text>"`: append to the ticket's history and its context file (read by its next run).
import { local, nowMs } from "../../lib/time.ts";
import { appendContext } from "../../tasks/context.ts";
import { addNote, mustGet } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "note",
  help: 'radar note <id> "<text>"      append to the ticket\'s history and context file (read by its next run)',
  context: { proc: "cli" },
  run: (c, a) => {
    const t = mustGet(c.db, need(a.pos[0], "ticket id"));
    const text = need(a.pos.slice(1).join(" "), "note text");
    addNote(c.db, c.actor, t.id, text);
    appendContext(c.home, t, `Note (${c.actor}, ${local(nowMs()).slice(0, 16)})`, text);
    return out(`noted on ${t.id}`);
  },
});
