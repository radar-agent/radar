// `radar stop` (or `radar quit`): close Radar's tabs and workers, saving work in progress (src/herdr/session.ts).
import { stopSession } from "../../herdr/session.ts";
import { RADAR_CMD } from "../../lib/self.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "stop",
  aliases: ["quit"],
  help: "radar stop [--server]         stop Radar's tabs and workers, saving work in progress; other tabs stay. --server stops Herdr too",
  context: { proc: "stop", console: "off" },
  run: async (c, a) => {
    // Printed before closing: when this runs inside the workspace, closing it ends this process too.
    const said = await stopSession({ ...c, server: bool(a, "server"), radarCmd: RADAR_CMD, say: out });
    out(said.length ? "Radar is stopped. `radar` brings it back." : "Nothing to stop.");
    return 0;
  },
});
