// `radar repo services <repo> compose|none`: its compose file's services, up for each checkout and down after.
import { getRepo } from "../../../pool/repos.ts";
import { COMPOSE_STEPS, type Steps } from "../../../pool/steps.ts";
import { perform } from "../../../resources/registry.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "repo services",
  help: "radar repo services <name> compose|none   each checkout starts its compose file's services first, and takes them down after",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const repo = getRepo(c.db, need(a.pos[0], "repo name"));
    const kind = need(a.pos[1], "compose or none");
    if (kind !== "compose" && kind !== "none") throw new UsageError("radar repo services <repo> compose|none");
    const { up: _u, down: _d, ...rest } = repo.steps;
    const next: Steps = kind === "compose" ? { ...rest, ...COMPOSE_STEPS } : rest;
    perform(c, "repo", "patch", { id: repo.name, input: { steps: JSON.stringify(next) } });
    return out(
      kind === "compose"
        ? `${repo.name}: each checkout starts its compose services before the agent (docker compose up --wait, as project radar-${repo.name}-s<n>, ports from RADAR_PORT_BASE) and takes them down with their volumes when it's released.`
        : `${repo.name}: no services for its checkouts.`,
    );
  },
});
