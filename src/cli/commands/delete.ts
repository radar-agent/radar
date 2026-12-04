// `radar delete <resource> <id>`: remove a record (src/cli/records.ts).
import { defineCommand } from "../command.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "delete",
  help: "radar delete <resource> <id>",
  context: { proc: "cli", console: "info" },
  run: (c, a) => recordOp(c, "delete", a),
});
