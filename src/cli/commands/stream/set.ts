// `radar stream set <name> --<flag> <value>…`: change a stream; `general` sets General's autonomy.
import { perform, type Record_ } from "../../../resources/registry.ts";
import { autonomyLine, setAutonomy } from "../../../tasks/autonomy.ts";
import { GENERAL, getStream } from "../../../tasks/streams.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { autonomyInput, said, streamInput } from "./shared.ts";

export default defineCommand({
  name: "stream set",
  text: { flags: ["goal", "milestone", "done-when", "title-match"] },
  help: `radar stream set <name> --<flag> <value>...   change one (a list flag replaces that list; none clears it)
          [--goal "…"] [--milestone "…"] [--done-when "…"]   what it's for, the next checkable step, how to tell
          [--default-base <trunk>|none] [--on-demand [false]]   where a ticket filed into it without --base starts;
                              on demand: it runs work as it arrives and is never reported starved or planned
          [--autonomy 0-3|off|ask|queue|plan --why "…"]   how far Radar drives its work: off (only you queue it), ask
                              (the lead's batches wait for your yes), queue (the lead queues its planned work), plan
                              (the default: a stream that runs dry plans its own next batch)
          [--autonomy-max 0-4] [--pin|--unpin]   yours only: the ceiling, and a pin (the lead may lower a pinned
                              level, not raise it; setting a level yourself pins it). general sets General's.`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "stream name");
    if (id === GENERAL) {
      // General isn't a stream record: its autonomy is the config's (autonomy, autonomyMax, autonomyPinned).
      const i = autonomyInput(a);
      const other = [...a.flags.keys()].filter((k) => !["autonomy", "autonomy-max", "pin", "unpin", "why"].includes(k));
      if (other.length || !Object.keys(i).filter((k) => k !== "why").length)
        throw new UsageError(
          "General takes only --autonomy, --autonomy-max, --pin/--unpin and --why (its workers are what the streams don't reserve)",
        );
      const r = setAutonomy(c, c.actor, null, {
        level: i.autonomy as number | undefined,
        max: i.autonomy_max as number | undefined,
        pin: i.pinned as boolean | undefined,
        why: i.why as string | undefined,
      });
      return out(`General: autonomy ${autonomyLine(r)}`);
    }
    return said(c, perform(c, "stream", "patch", { id, input: streamInput(a, getStream(c.db, id)) }) as Record_);
  },
});
