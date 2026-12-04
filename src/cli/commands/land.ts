// `radar land <id> [--onto B]`: the old name of `radar trunk land` (src/pool/trunk.ts).
import { defineCommand, runIn } from "../command.ts";
import trunkLand from "./trunk/land.ts";

export default defineCommand({
  name: "land",
  help: "radar land <id> [--onto B]     put a local-landing ticket's commits on its trunk (radar trunk land; never pushes)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => runIn(trunkLand, c, a),
});
