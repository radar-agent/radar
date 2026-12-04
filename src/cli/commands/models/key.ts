// `radar models key <provider> [--remove]`: save an API key for pi (read from stdin; never shown).
import { event } from "../../../data/db.ts";
import { PI_PROVIDERS, removeProviderKey, setProviderKey } from "../../../harness/offers.ts";
import { bool, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { readSecretLine } from "../../prompt.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models key",
  help: `radar models key <provider> [--remove]   save an API key for pi (read from stdin; never shown): ${PI_PROVIDERS.slice(0, 4)
    .map((p) => p.id)
    .join(", ")}, …`,
  context: MODELS_CONTEXT,
  run: async (c, a) => {
    const provider = need(a.pos[0], `provider (${PI_PROVIDERS.map((p) => p.id).join(", ")})`);
    if (bool(a, "remove")) {
      removeProviderKey(provider);
      event(c.db, c.actor, "model_key_removed", null, { provider });
      return out(`Removed ${provider}'s key from pi.`);
    }
    const key = await readSecretLine(`Paste ${provider}'s API key (it isn't shown), then press Enter: `);
    setProviderKey(provider, key);
    event(c.db, c.actor, "model_key_set", null, { provider });
    return out(
      `pi/${provider} is ready. Its catalog is opt-in: radar models list --connection pi/${provider} --all, then radar models enable pi/${provider}/<model>.`,
    );
  },
});
