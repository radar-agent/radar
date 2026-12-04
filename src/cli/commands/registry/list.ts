// `radar registry list`: the package registries Radar's installs get tokens for, and where each token comes from.
import { normalHost } from "../../../pool/registries.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "registry list",
  help: "radar registry list | remove <host>",
  context: { proc: "registry", console: "off" },
  run: (c) => {
    const list = c.cfg.registries;
    if (!list.length)
      return out(
        'No registries set up. Radar\'s installs use ~/.npmrc (or ~/.radar/npmrc if you make one).\nPrivate packages: radar registry add <host> --secret NAME | --token-command "<command>" | --token-env VAR',
      );
    return out(
      list
        .map(
          (r) =>
            `${normalHost(r.host)}  token from ${r.tokenSecret ? `the vault (${r.tokenSecret})` : r.tokenCommand ? `\`${r.tokenCommand.join(" ")}\`` : `$${r.tokenEnv}`}`,
        )
        .join("\n"),
    );
  },
});
