// `radar machine set <name> --pool <repo>=<n> | --step <repo>.<step>=<command>`: a machine's own checkouts and steps
// for a repo (an empty value clears one).
import { listMachines, setMachineRepo } from "../../../machines/machines.ts";
import { parseCommand, STEP_NAMES, type StepName } from "../../../pool/steps.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "machine set",
  help: [
    `radar machine set <name> --pool <repo>=<n>
                               how many checkouts of a repo that machine keeps (default 8); <repo>= clears it`,
    `radar machine set <name> --step <repo>.<step>=<command>
                               that machine's own setup|up|health|down for a repo (<repo>.<step>= clears it)`,
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const m = need(a.pos[0], "machine name");
    const pools = a.flags.get("pool") ?? [];
    const steps = a.flags.get("step") ?? [];
    if (!pools.length && !steps.length)
      throw new UsageError(
        "radar machine set <name> --pool <repo>=<n> | --step <repo>.<step>=<command> (repeat for more; an empty value clears it)",
      );
    for (const p of pools) {
      const [repo, n] = p.split("=");
      if (!repo || n === undefined) throw new UsageError(`--pool is <repo>=<n>, e.g. --pool web=3 (got ${p})`);
      setMachineRepo(c.db, c.actor, m, repo, { pool_size: n === "" ? null : Number(n) });
    }
    for (const p of steps) {
      const at = p.indexOf("=");
      const [repo, step] = (at < 0 ? p : p.slice(0, at)).split(".");
      if (at < 0 || !repo || !STEP_NAMES.includes(step as StepName))
        throw new UsageError(
          `--step is <repo>.<${STEP_NAMES.join("|")}>=<command>, e.g. --step web.up="docker compose up -d --wait" (got ${p})`,
        );
      const now = listMachines(c.db).find((x) => x.name === m)?.repos[repo]?.steps ?? {};
      const { [step as StepName]: _old, ...others } = now;
      const value = p.slice(at + 1);
      setMachineRepo(c.db, c.actor, m, repo, {
        steps: value.trim() ? { ...others, [step as StepName]: { run: parseCommand(value) } } : others,
      });
    }
    const after = listMachines(c.db).find((x) => x.name === m);
    return out(
      `${m}: ${
        Object.entries(after?.repos ?? {})
          .map(([r, s]) =>
            [
              `${r} keeps ${s.pool_size ?? 8} checkouts`,
              ...STEP_NAMES.filter((k) => s.steps?.[k]).map((k) => `its ${k} here is ${s.steps?.[k]?.run.join(" ")}`),
            ].join(", "),
          )
          .join("; ") || "every repo keeps 8 checkouts and uses its own steps"
      } (it takes effect on its next run of that repo)`,
    );
  },
});
