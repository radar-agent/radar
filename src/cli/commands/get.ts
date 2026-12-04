// `radar get <resource> [id]`: one record, or a list of them (src/cli/records.ts).
import { RESOURCES } from "../../resources/registry.ts";
import { defineCommand } from "../command.ts";
import { recordOp } from "../records.ts";

export default defineCommand({
  name: "get",
  help: [
    `radar get <resource> [id] [--json] [--<filter> v]     resources: ${RESOURCES.map((r) => r.name).join(", ")}`,
    "radar get commitments [--status open] [--mine true]     radar patch commitment <id> --status done",
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => recordOp(c, "get", a),
});
