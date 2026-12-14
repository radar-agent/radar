// `radar outbox withdraw <id>`: Radar takes back a message it holds for the person's OK that no longer fits. It won't
// be sent, and it leaves the person's inbox.

import { need } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { withdraw } from "../../outbox.ts";
import { flagOf } from "../../service.ts";
import { asUsage } from "../actions.ts";

export default defineCommand({
  name: "outbox withdraw",
  help: "radar outbox withdraw <id> [--why \"…\"]   take back a message waiting for the person's OK: it won't be sent",
  context: { proc: "cli", console: "off" },
  run: async (c, a) => {
    const id = need(a.pos[0], "outbox id");
    return out(await asUsage(async () => withdraw(c, id, flagOf(a, "why") ?? null)));
  },
});
