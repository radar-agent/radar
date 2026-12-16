// `radar write "<brief>"`: a draft in a voice (src/voices/drafts.ts).
import { write } from "../../voices/drafts.ts";
import { flag, need, readInput } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "write",
  text: { pos: 0 },
  help: 'radar write "<brief>" [--kind email|chat|support|social|github|doc|release-notes|readme] [--audience customer|teammate|leadership|buyer|public] [--voice v] [--context file]',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const d = write(
      { ...c },
      {
        brief: need(a.pos.join(" "), "brief"),
        kind: flag(a, "kind"),
        audience: flag(a, "audience"),
        voice: flag(a, "voice") ?? null,
        style: flag(a, "style") ?? null,
        context: flag(a, "context") ? readInput(flag(a, "context") as string) : undefined,
      },
    );
    return out(
      `${d.text}\n\n— draft ${d.id}, saved to ${d.path}${d.notes ? `\n  the writer's notes for you:\n${d.notes.replace(/^/gm, "    ")}` : ""}\n  edit the file, then: radar draft finish ${d.id}   (your changes teach the voice)`,
    );
  },
});
