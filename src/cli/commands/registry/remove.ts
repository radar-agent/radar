// `radar registry remove <host>`: installs stop getting a token for it.
import { normalHost, removeRegistry } from "../../../pool/registries.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "registry remove",
  context: { proc: "registry", console: "off" },
  run: (c, a) => {
    const h = normalHost(need(a.pos[0], "registry host, e.g. npm.pkg.github.com"));
    if (!removeRegistry(c.home, c.cfg.registries, h)) throw new UsageError(`no registry ${h}`);
    return out(`removed ${h}`);
  },
});
