// `radar now`: the situation, as the lead is briefed on it (src/context/situation.ts).
import { lastTalked } from "../../context/compile.ts";
import { situation } from "../../context/situation.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "now",
  help: "radar now                     what's running, what starts next, what waits on you, what needs fixing",
  context: { proc: "now", console: "off" },
  run: (c) => out(situation(c, { since: lastTalked(c.db) })),
});
