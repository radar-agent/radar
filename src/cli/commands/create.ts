// `radar create <resource> --<field> <value>…`: a new record (src/cli/records.ts).
import { defineCommand } from "../command.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "create",
  help: "radar create <resource> --<field> <value>...",
  context: { proc: "cli", console: "info" },
  run: (c, a) => recordOp(c, "create", a),
});
