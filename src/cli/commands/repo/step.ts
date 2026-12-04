// `radar repo step <repo> [<step> <command…> [--timeout S] | <step> --clear]`: what readies its checkouts.
import { getRepo } from "../../../pool/repos.ts";
import { parseCommand, STEP_NAMES, STEP_TIMEOUT, type StepName, type Steps } from "../../../pool/steps.ts";
import { perform } from "../../../resources/registry.ts";
import { bool, flag, need, needInt, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "repo step",
  help: 'radar repo step <name> [<setup|up|health|down> "<command>" [--timeout S] | <step> --clear]   what readies each checkout beyond the install (a health check gates the agent), and tears it down',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const repo = getRepo(c.db, need(a.pos[0], "repo name"));
    const name = a.pos[1] as StepName | undefined;
    const say = (steps: Steps) =>
      out(
        STEP_NAMES.filter((k) => steps[k])
          .map((k) => `${k.padEnd(7)} ${steps[k]?.run.join(" ")}  (${steps[k]?.timeout ?? STEP_TIMEOUT[k]}s)`)
          .join("\n") ||
          `${repo.name}: no steps; its checkouts get only the install. radar repo step ${repo.name} setup "<command>" adds one.`,
      );
    if (!name) return say(repo.steps);
    if (!STEP_NAMES.includes(name)) throw new UsageError(`a step is one of ${STEP_NAMES.join(", ")}`);
    const next: Steps = { ...repo.steps };
    if (bool(a, "clear")) delete next[name];
    else
      next[name] = {
        run: parseCommand(need(a.pos.slice(2).join(" ") || undefined, `the ${name} command, e.g. "./scripts/radar-${name}.sh"`)),
        ...(flag(a, "timeout") ? { timeout: needInt(flag(a, "timeout"), "--timeout") } : {}),
      };
    perform(c, "repo", "patch", { id: repo.name, input: { steps: JSON.stringify(next) } });
    return say(next);
  },
});
