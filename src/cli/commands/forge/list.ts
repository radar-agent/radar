// `radar forge list`: each host you connected, and which repos' PRs go to it.
import { forgeViews } from "../../../forge/manage.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { FORGE_CONTEXT, forgeErrors } from "./shared.ts";

export default defineCommand({
  name: "forge list",
  help: "radar forge list                     each host you connected, and which repos' PRs go to it",
  context: FORGE_CONTEXT,
  run: (c) =>
    forgeErrors(() => {
      const v = forgeViews(c);
      return out(
        [
          ...(v.forges.length
            ? v.forges.map(
                (f) =>
                  `${f.host.padEnd(22)} ${f.kind.padEnd(8)}${f.url ? ` ${f.url}` : ""}${f.secret ? ` · token ${f.secret}${f.tokenSet ? "" : " (not in the vault)"}` : ""}${f.user ? ` · as ${f.user}` : ""}${f.owners?.length ? ` · for ${f.owners.join(", ")}` : ""}${f.hook ? " · webhook" : ""}${f.repos.length ? ` · repos: ${f.repos.join(", ")}` : ""}`,
              )
            : ["No hosts connected: github.com works through the GitHub CLI's login (gh auth login)."]),
          ...(v.github.length ? [`github.com (gh's login): ${v.github.join(", ")}`] : []),
          ...v.unknown.map(
            (r) => `${r}: its remote isn't on a host Radar knows; its branches push, but no PRs (radar forge add <host> --kind …)`,
          ),
        ].join("\n"),
      );
    }),
});
