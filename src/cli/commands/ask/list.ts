// `radar ask list`: the asks, as `radar get asks` lists them.
import { defineCommand } from "../../command.ts";
import { recordOp } from "../../records.ts";

export default defineCommand({
  name: "ask list",
  help: "radar ask list [--status open|answered|withdrawn] [--ticket id]   the asks",
  // Only on its own: `radar ask list the open ones?` is a question.
  accepts: (pos) => pos.length === 0,
  context: { proc: "cli" },
  run: (c, a) => recordOp(c, "get", { ...a, pos: ["ask"] }),
});
