// `radar models server probe <url> [--key K]`: which models a server offers.
import { probeServer } from "../../../../harness/offers.ts";
import { flag, need } from "../../../args.ts";
import { defineCommand } from "../../../command.ts";
import { out } from "../../../output.ts";
import { MODELS_CONTEXT } from "../shared.ts";

export default defineCommand({
  name: "models server probe",
  context: MODELS_CONTEXT,
  run: async (_c, a) => {
    const r = await probeServer(need(a.pos[0], "server URL, e.g. http://127.0.0.1:11434/v1"), flag(a, "key") ?? null);
    if (r.ok) return out(`It serves: ${r.models.join(", ")}`);
    out(r.why);
    return 1;
  },
});
