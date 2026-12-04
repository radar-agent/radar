// `radar meet`: the get-to-know-you conversation (src/lead/meet.ts).
import { AttendedError } from "../../lead/attended.ts";
import { meet } from "../../lead/meet.ts";
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "meet",
  help: "radar meet                    a short get-to-know-you conversation, so every agent knows who it works for",
  context: { proc: "meet", console: "info" },
  run: (c) => {
    let r: ReturnType<typeof meet>;
    try {
      r = meet(c);
    } catch (e) {
      if (e instanceof AttendedError) throw new UsageError(e.message);
      throw e;
    }
    out(
      r.learned > 0
        ? `\nRadar learned ${r.learned} thing(s) about you (radar get note me). Every agent now starts knowing them.\nNext: radar`
        : "\nNothing recorded this time. Run radar meet whenever you like.\nNext: radar demo, then radar",
    );
    return r.code;
  },
});
