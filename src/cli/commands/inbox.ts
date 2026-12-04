// `radar inbox [--pane]`: everything waiting on you (src/inbox/inbox.ts).
import { inboxPane, printInbox } from "../../inbox/inbox.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "inbox",
  help: "radar inbox [--pane]          everything waiting on you: review, parked tickets, rules to accept, flags",
  context: { proc: "inbox", console: "off" },
  run: async (c, a) => (bool(a, "pane") ? await inboxPane(c) : printInbox(c)),
});
