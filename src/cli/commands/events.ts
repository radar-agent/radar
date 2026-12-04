// `radar events`: what needs the lead since it last looked (src/lead/wake.ts).

import { takeNews } from "../../lead/wake.ts";
import { local, parseWhen } from "../../lib/time.ts";
import { bool, flag } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "events",
  help: "radar events [--wait] [--timeout 30m] [--peek]   what needs the lead since it last looked (workers back, failed, asking)",
  context: { proc: "events", console: "off" },
  run: async (c, a) => {
    const timeout = flag(a, "timeout");
    const until = timeout ? parseWhen(timeout.startsWith("P") ? timeout : `PT${timeout.toUpperCase()}`, "--timeout") : null; // 30m, 2h, or PT30M
    const items = await takeNews(c.db, c.cfg.askLeadMs, { wait: bool(a, "wait"), peek: bool(a, "peek"), until });
    return out(items.length ? items.map((i) => `${local(i.at, "time")}  ${i.text}`).join("\n") : "Nothing new since the lead last looked.");
  },
});
