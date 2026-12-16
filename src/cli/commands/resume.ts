// `radar resume [<connection>[/<model>]]`: start workers again after a hold; with a connection (claude/subscription),
// only its holds, and with a model on it (grok/cursor/grok-4.7), only that model's own; the others keep theirs
// (src/conductor/conductor.ts).
import { resumeWorkers } from "../../conductor/conductor.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "resume",
  help: `radar resume [<connection>[/<model>]]   start workers again after a hold (a usage limit, or agents dying at
                              start); with a connection (claude/subscription), only its holds; with a model on it
                              (grok/cursor/grok-4.7), only that model's hold for its own limit. A usage-limit hold also
                              checks itself every 5 minutes and lifts once a request goes through`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const target = a.pos[0];
    const [harness, connection, ...model] = target ? target.split("/") : [];
    const account = harness && connection ? `${harness}/${connection}` : harness;
    const held = resumeWorkers(c.db, c.actor, account, model.length ? model.join("/").replace(/@.*$/, "") : null);
    if (target)
      return out(
        held
          ? `${target}: workers start on it again on the conductor's next tick (the hold was: ${held}). Other holds stay.`
          : `${target} wasn't held; nothing to resume.`,
      );
    return out(
      held ? `Workers start again on the conductor's next tick (the hold was: ${held}).` : "Workers weren't held; nothing to resume.",
    );
  },
});
