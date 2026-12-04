// `radar pool docker [--prune]`: Docker's disk against the budget; --prune brings it under (what a checkout's release
// starts, detached).
import { dockerBudget, dockerFree, dockerLimits, dockerUse, gb } from "../../../pool/docker.ts";
import { bool } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { poolCtx } from "../../context.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "pool docker",
  help: `radar pool docker [--prune]   Docker's disk against the budget; --prune brings it under (build cache and dangling
                              images only; a checkout's release does this on its own)`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const lim = dockerLimits(c.cfg.budget);
    const freeText = (f: number | null) => (f === null ? "free space unknown" : `${gb(f)} free`);
    if (bool(a, "prune")) {
      const r = dockerBudget(poolCtx(c));
      if (!r)
        return out(
          lim
            ? "Docker isn't running here (or docker system df failed): nothing to check."
            : "The Docker budget is off (budget.dockerMaxGB is 0).",
        );
      if (!r.steps.length)
        return out(
          `Docker uses ${gb(r.before.total)} with ${freeText(r.freeBefore)}, within the budget (${gb(lim?.max ?? 0)} used, ${gb(lim?.floor ?? 0)} free): nothing pruned.`,
        );
      return out(
        [
          ...r.steps.map((s) => `Pruned ${s.name}: freed ${gb(s.freed)}.`),
          `Docker: ${gb(r.before.total)} → ${gb(r.after.total)} used, ${freeText(r.freeBefore)} → ${freeText(r.freeAfter)}.`,
          ...(r.over
            ? [
                `Still over the budget (${gb(lim?.max ?? 0)} used, ${gb(lim?.floor ?? 0)} free): the rest is tagged images, volumes and the cache they share, which Radar doesn't delete.`,
              ]
            : []),
        ].join("\n"),
      );
    }
    const u = dockerUse();
    if (!u) return out("Docker isn't running here (or docker system df failed).");
    const free = lim ? dockerFree() : null;
    const over = lim && (u.total > lim.max || (free !== null && free < lim.floor));
    return out(
      [
        `Docker uses ${gb(u.total)} (${freeText(free)}): images ${gb(u.images)}, build cache ${gb(u.cache)}, volumes ${gb(u.volumes)}, containers ${gb(u.containers)}.`,
        lim
          ? `Budget: prune past ${gb(lim.max)} used or under ${gb(lim.floor)} free, down to ${gb(lim.target)}; no checkout work starts under ${gb(lim.floor)} free (budget.dockerMaxGB, dockerTargetGB, dockerMinFreeGB). ${over ? "Over: radar pool docker --prune" : "Within it."}`
          : "The Docker budget is off (budget.dockerMaxGB is 0).",
      ].join("\n"),
    );
  },
});
