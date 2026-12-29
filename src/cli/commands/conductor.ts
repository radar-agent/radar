// `radar conductor [--once]`: the queue loop in this terminal (radar opens it in a tab; src/conductor/start.ts).
import { startConductor } from "../../conductor/start.ts";
import { RESTART_EXIT, TERMINATED_EXIT } from "../../lib/restart.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "conductor",
  help: "radar conductor [--once]      run the queue loop in this terminal (radar opens it in a tab)",
  context: { proc: "conductor", console: "info" },
  run: async (c, a) => {
    const once = bool(a, "once");
    const r = await startConductor(c, once);
    if (once) out(JSON.stringify(r));
    return r === "restart" ? RESTART_EXIT : r === "terminated" ? TERMINATED_EXIT : 0;
  },
});
