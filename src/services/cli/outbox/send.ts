// `radar outbox send <id>`: sends one message the person approved, in a process of its own (started by the inbox, so
// it never waits on a service). Only an approved message is sent.

import { need } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { sendApproved } from "../../outbox.ts";
import { asUsage, serviceCtx } from "../actions.ts";

export default defineCommand({
  name: "outbox send",
  hidden: true,
  context: { proc: "outbox", console: "off" },
  run: async (c, a) => {
    const r = await asUsage(() => sendApproved(serviceCtx(c), need(a.pos[0], "outbox id")));
    return out(`${r.id}: ${r.status}${r.result ? ` (${r.result})` : ""}`);
  },
});
