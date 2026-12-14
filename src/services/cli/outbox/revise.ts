// `radar outbox revise <id> --body <file|->`: Radar replaces the text of a message it holds for the person's OK (waiting,
// or sent back with their note), in place: the same inbox item, never a second one beside it.

import { need } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { revise } from "../../outbox.ts";
import { flagOf, textFrom } from "../../service.ts";
import { asUsage } from "../actions.ts";

export default defineCommand({
  name: "outbox revise",
  help: 'radar outbox revise <id> --body <file|-> [--why "…"]   new text for a message waiting for the person\'s OK (or sent back)',
  context: { proc: "cli", console: "off" },
  run: async (c, a) => {
    const id = need(a.pos[0], "outbox id");
    return out(await asUsage(async () => revise(c, id, textFrom(a, "body"), flagOf(a, "why") ?? null)));
  },
});
