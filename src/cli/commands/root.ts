// `radar` on its own: open Radar's Herdr workspace and attach (src/herdr/session.ts). `radar --version` and `radar
// --help` are the dispatcher's (src/cli/dispatch.ts).
import { startSession } from "../../herdr/session.ts";
import { RADAR_CMD, tabEnv } from "../../lib/self.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "",
  help: "radar                         open Radar's herdr workspace (radar, inbox, conductor, ui and logs tabs) and attach",
  context: { proc: "session", console: "info" },
  run: async (c) => await startSession({ home: c.home, cfg: c.cfg, log: c.log, radarCmd: RADAR_CMD, env: tabEnv(c.home) }),
});
