// `radar trace <belief-id>`: what a belief rests on, all the way down (src/memory/notes.ts).
import { trace } from "../../memory/notes.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "trace",
  help: "radar trace <belief-id>          what a belief rests on, all the way down",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const lines = trace(c.db, need(a.pos[0], "belief id").replace(/^belief:/, ""));
    return out(lines.length ? lines.join("\n") : "no such belief");
  },
});
