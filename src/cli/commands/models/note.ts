// `radar models note <target> "<text>" [--tag fast]...`: your notes on a model or connection (the lead reads them).
import { flags, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models note",
  text: { pos: 1 },
  help: 'radar models note <target> "<text>" [--tag fast]...   your notes on a model or connection (the lead reads them)',
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const [arg, ...more] = a.pos;
    const target = need(arg, "connection or model");
    return change(
      c,
      [{ op: "note", target, notes: more.join(" "), ...(flags(a, "tag").length ? { tags: flags(a, "tag") } : {}) }],
      `Noted on ${target}.`,
    );
  },
});
