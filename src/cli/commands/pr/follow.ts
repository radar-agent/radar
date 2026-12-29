// `radar pr follow`: one of the PR follower's reads, as the conductor (src/prs/follow.ts starts it when one is due).
import { forgeFor } from "../../../forge/router.ts";
import { setKnown } from "../../../lib/redact.ts";
import { followPrs } from "../../../prs/follow.ts";
import { allValues } from "../../../secrets/vault.ts";
import { defineCommand } from "../../command.ts";

export default defineCommand({
  name: "pr follow",
  hidden: true,
  context: { proc: "pr-follow", console: "off" },
  run: (c) => {
    setKnown(allValues(c)); // its logs and events mask the vault's values by name, as the conductor's do
    followPrs({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, gh: forgeFor(c) });
    return 0;
  },
});
