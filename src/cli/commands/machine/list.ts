// `radar machine list`: every machine: what it has, what it runs, its Radar version, when it was last heard from.
import { local, nowMs } from "../../../lib/time.ts";
import { healthRows } from "../../../machines/health.ts";
import { listMachines, machineSeen, nodeModels } from "../../../machines/machines.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "machine list",
  help: "radar machine list             every machine: what it has, what it runs, its Radar version, when it was last heard from",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    const now = nowMs();
    const sick = healthRows(c.db);
    return out(
      listMachines(c.db)
        .map((m) => {
          const { lastSeen, harnesses: offers } = machineSeen(c.db, m.name);
          const seen =
            m.kind === "local"
              ? "this machine"
              : lastSeen
                ? now - lastSeen < 60_000
                  ? "connected"
                  : `last heard from ${local(lastSeen)}`
                : "hasn't joined yet";
          const pools = Object.entries(m.repos).map(([r, s]) => `${r}: ${s.pool_size} checkouts`);
          const models = nodeModels(m);
          return [
            `${m.name.padEnd(14)} ${m.kind.padEnd(5)} ${m.enabled ? "on " : "off"}  ${seen}${m.version ? ` · Radar ${m.version}` : ""}${offers.length ? ` · runs ${offers.join(", ")}` : ""}${models.length ? ` · its servers: ${models.join(", ")}` : ""}${m.cpus ? ` · ${m.cpus} CPUs` : ""}${m.ram_gb ? `, ${m.ram_gb} GB` : ""}${m.labels.length ? ` · ${m.labels.join(", ")}` : ""}${pools.length ? ` · ${pools.join(", ")}` : ""}`,
            ...(m.refused ? [`${"".padEnd(14)} gets no work: ${m.refused}`] : []),
            ...sick
              .filter((h) => h.machine === m.name && h.retry_at > now)
              .map(
                (h) =>
                  `${"".padEnd(14)} no ${h.repo} work until ${local(h.retry_at, "time")}: its ${h.step} step failed (${h.output.split("\n").filter(Boolean).at(-1)?.slice(0, 120) ?? ""}); radar machine recheck ${m.name}`,
              ),
          ].join("\n");
        })
        .join("\n"),
    );
  },
});
