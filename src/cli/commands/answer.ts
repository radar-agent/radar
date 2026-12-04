// `radar answer <ask-id> <N | r | "your own words">`: answer an ask (src/inbox/asks.ts).
import { answerAsk } from "../../inbox/asks.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "answer",
  help: 'radar answer <ask-id> <N | r | "your own words">   the lead answers workers\' asks; yours are yours',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [id, ...words] = a.pos;
    const v = words.join(" ").trim();
    const r = /^\d+$/.test(v)
      ? answerAsk(c.db, c.actor, need(id, "ask id"), { choice: Number(v) - 1 })
      : v === "r" || v === "recommended"
        ? answerAsk(c.db, c.actor, need(id, "ask id"), { recommended: true })
        : answerAsk(c.db, c.actor, need(id, "ask id"), { text: need(v, "an option number, r, or your answer") });
    return out(`${r.id} answered: ${r.answer}`);
  },
});
