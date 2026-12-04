// `radar resume [<connection>]`: start workers again after a hold; with a connection (claude/subscription), only its
// hold, and the others keep theirs (src/conductor/conductor.ts).
import { resumeWorkers } from "../../conductor/conductor.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "resume",
  help: `radar resume [<connection>]   start workers again after a hold (a usage limit, or agents dying at start); with a
                              connection (claude/subscription), only its hold. A usage-limit hold also checks itself
                              every 5 minutes and lifts once a request goes through`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const account = a.pos[0];
    const held = resumeWorkers(c.db, c.actor, account);
    if (account)
      return out(
        held
          ? `${account}: workers start on it again on the conductor's next tick (the hold was: ${held}). Other connections keep their holds.`
          : `${account} wasn't held; nothing to resume.`,
      );
    return out(
      held ? `Workers start again on the conductor's next tick (the hold was: ${held}).` : "Workers weren't held; nothing to resume.",
    );
  },
});
