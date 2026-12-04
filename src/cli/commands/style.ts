// `radar style [list]`: the styles documents and the web UI can use (src/styles/tokens.ts); `radar style css <name>`
// is in style/.
import { listStyles } from "../../styles/tokens.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "style",
  help: "radar style list | css <name>",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    for (const s of listStyles(c.home)) process.stdout.write(`${s.name}  (${s.layer})\n`);
    return 0;
  },
});
