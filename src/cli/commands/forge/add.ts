// `radar forge add <host> --kind forgejo|gitea|github …`: connect a git host (tested first).
import type { ForgeKind } from "../../../forge/forge.ts";
import { FORGE_KINDS } from "../../../forge/hosts.ts";
import { addForge } from "../../../forge/manage.ts";
import { bool, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { FORGE_CONTEXT, forgeErrors, hostArg } from "./shared.ts";

export default defineCommand({
  name: "forge add",
  help: `radar forge add <host> --kind forgejo|gitea|github [--url https://…] [--secret NAME] [--user U] [--owners a,b]
                                     connect a host: its kind, its web address if not https://<host>, the vault
                                     name of its API token (radar secret set NAME first), or for GitHub the gh
                                     account to use (for every repo there, or only these owners'). Tested first.`,
  context: FORGE_CONTEXT,
  run: (c, a) =>
    forgeErrors(() => {
      const host = hostArg(a.pos[0]);
      const r = addForge(c, {
        host,
        kind: need(flag(a, "kind"), `--kind (${FORGE_KINDS.join(", ")})`) as ForgeKind,
        ...(flag(a, "url") ? { url: flag(a, "url") as string } : {}),
        ...(flag(a, "secret") ? { secret: flag(a, "secret") as string } : {}),
        ...(flag(a, "user") ? { user: flag(a, "user") as string } : {}),
        ...(flag(a, "owners")
          ? {
              owners: (flag(a, "owners") as string)
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
            }
          : {}),
        test: !bool(a, "no-test"),
      });
      return out(
        `${host} connected (${r.entry.kind}${r.who ? `, as ${r.who}` : ""}). Repos whose remote is on it get their PRs opened and followed there: radar forge list`,
      );
    }),
});
