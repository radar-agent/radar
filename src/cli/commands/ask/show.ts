// `radar ask show <ask-id>`: one ask, as `radar show <ask-id>` prints it.
import { defineCommand } from "../../command.ts";
import { recordOp } from "../../records.ts";

export default defineCommand({
  name: "ask show",
  help: "radar ask show <ask-id>       an ask: its question, options, and its answer once it has one",
  // Only with an ask's id: `radar ask show the total?` is a question.
  accepts: (pos) => /^ask-/.test(pos[0] ?? ""),
  context: { proc: "cli" },
  run: (c, a) => recordOp(c, "get", { ...a, pos: ["ask", a.pos[0] as string] }),
});
