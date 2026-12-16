// `radar tell <ticket> "…"`: a message for its running worker, delivered between its steps (src/conductor/tell.ts).
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "tell",
  text: { pos: 1 },
  help: 'radar tell <id> "<text>"      a message for its running worker, delivered between its steps',
  context: { proc: "cli" },
  run: async (c, a) => {
    const { tell } = await import("../../conductor/tell.ts");
    const id = need(a.pos[0], "ticket id");
    tell(c.db, c.actor, id, need(a.pos.slice(1).join(" "), "the message"));
    return out(`Left for ${id}'s worker: it gets it after its next tool call (radar peek ${id} shows when).`);
  },
});
