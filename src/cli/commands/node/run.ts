// `radar node run`: (on the worker machine) work for the hub: dial out, take work, run it here.
import { readConf, runNode } from "../../../node/node.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "node run",
  help: "radar node run                 (on the worker machine) work for the hub: dial out, take work, run it here",
  context: { proc: "node", console: "info" },
  run: async (c) => {
    const ac = new AbortController();
    process.on("SIGINT", () => ac.abort());
    process.on("SIGTERM", () => ac.abort());
    const conf = readConf(c.home);
    out(`Working for ${conf.hub} as ${conf.machine}. Ctrl-C stops (running work is stopped and comes back to the queue).`);
    await runNode({ home: c.home, log: c.log, db: c.db, cfg: c.cfg }, { signal: ac.signal });
    return 0;
  },
});
