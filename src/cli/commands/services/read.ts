// `radar services read <id>`: read a service now, whatever the schedule.

import { nowMs } from "../../../lib/time.ts";
import { sourceCtx } from "../../../services/pipelines.ts";
import { pollServices } from "../../../services/service.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { serviceArg } from "./shared.ts";

export default defineCommand({
  name: "services read",
  help: "radar services read <id>         read it now, whatever the schedule",
  context: { proc: "services", console: "off" },
  run: async (c, a) => {
    const s = serviceArg(c.cfg, "read", a.pos[0]);
    const r = await pollServices(sourceCtx({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor }), [s], nowMs(), {
      force: true,
    });
    return out(
      r.found ? `${s.name}: ${r.found} new, queued for reading (the conductor's ingest tab reads them)` : `${s.name}: nothing new`,
    );
  },
});
