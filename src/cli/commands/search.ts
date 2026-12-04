// `radar search "<words>"`: memory, rules, the journal, sources and tickets (src/memory/search.ts).
import { search } from "../../memory/search.ts";
import { bool, flag, flags, need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "search",
  help: 'radar search "<words>" [--kind note,belief,rule,journal,source,ticket] [--limit 10]',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const hits = search(c.db, need(a.pos.join(" "), "words"), { kinds: flags(a, "kind"), limit: Number(flag(a, "limit") ?? 10) });
    if (bool(a, "json")) return out(JSON.stringify(hits, null, 2));
    if (!hits.length) return out("(nothing found)");
    for (const h of hits) process.stdout.write(`${h.ref}  ${h.title}\n    ${h.snippet.replace(/\s+/g, " ").slice(0, 160)}\n`);
    return 0;
  },
});
