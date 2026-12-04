// `radar lead [--fresh | --resume <id>]`: talk with Radar (src/lead/sessions.ts).
import { AttendedError } from "../../lead/attended.ts";
import { talkWithLead } from "../../lead/sessions.ts";
import { bool, flag, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "lead",
  help: "radar lead [--fresh | --resume <id>]   talk with Radar, picking up the last conversation (or a new one, or that one)",
  context: { proc: "lead", console: "info" },
  run: async (c, a) => {
    const resume = flag(a, "resume");
    try {
      return await talkWithLead(c, { fresh: bool(a, "fresh"), ...(resume ? { resume } : {}) });
    } catch (e) {
      if (e instanceof AttendedError) throw new UsageError(e.message);
      throw e;
    }
  },
});
