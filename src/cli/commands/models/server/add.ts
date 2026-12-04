// `radar models server add <id> --url <url> --model <id>[:context]... [--name "…"] [--key K]`: a server's models for pi.
import { event } from "../../../../data/db.ts";
import { saveServer } from "../../../../harness/offers.ts";
import { flag, flags, need } from "../../../args.ts";
import { defineCommand } from "../../../command.ts";
import { out } from "../../../output.ts";
import { MODELS_CONTEXT } from "../shared.ts";

export default defineCommand({
  name: "models server add",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const id = need(a.pos[0], "server id (how configurations name it: pi/<id>/<model>)");
    const models = flags(a, "model").map((m) => {
      const i = m.lastIndexOf(":");
      const ctx = i > 0 ? Number(m.slice(i + 1)) : Number.NaN;
      return Number.isFinite(ctx) ? { id: m.slice(0, i), context: ctx } : { id: m, context: 32768 };
    });
    saveServer({ id, name: flag(a, "name") ?? id, baseUrl: need(flag(a, "url"), "--url"), apiKey: flag(a, "key") ?? null, models });
    event(c.db, c.actor, "model_server_saved", null, { id, baseUrl: flag(a, "url"), models: models.map((m) => m.id) });
    return out(`Saved ${id}. Its models are pi/${id}/<model>, switched on; check one: radar models test pi/${id}/${models[0]?.id}`);
  },
});
