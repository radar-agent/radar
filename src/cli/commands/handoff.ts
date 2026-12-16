// `radar handoff <id> "<text>"`: replace the ticket's handoff note.
import { setHandoff } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "handoff",
  text: { pos: 1 },
  help: 'radar handoff <id> "<text>"   replace the ticket\'s handoff note',
  context: { proc: "cli" },
  run: (c, a) => {
    setHandoff(c.db, c.actor, need(a.pos[0], "ticket id"), need(a.pos.slice(1).join(" "), "handoff text"));
    return out("handoff saved");
  },
});
