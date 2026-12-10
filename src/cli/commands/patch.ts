// `radar patch <resource> <id> --<field> <value>…`: change a record (src/cli/records.ts).
import { defineCommand } from "../command.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "patch",
  help: [
    "radar patch <resource> <id> --<field> <value>...      e.g. radar patch repo web --push_remote origin --push_on review",
    'radar patch <resource> <id> --append-<field> "<text>"   add to a text field (a ticket\'s brief) instead of replacing it',
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => recordOp(c, "patch", a),
});
