// `radar peek <ticket> [--lines N] [--follow]`: what its worker is doing now.
import { local, nowMs } from "../../lib/time.ts";
import { bool, flag, need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "peek",
  help: "radar peek <id> [--follow]    what its worker is doing now: last steps, what it printed, messages",
  context: { proc: "cli" },
  run: async (c, a) => {
    const { peek } = await import("../../conductor/tell.ts");
    const id = need(a.pos[0], "ticket id");
    const show = () => {
      const p = peek(c, id, Number(flag(a, "lines") ?? 40));
      const lines = [
        `${p.ticket} ${p.title}`,
        `${p.running ? `running${p.startedAt ? ` for ${Math.round((nowMs() - p.startedAt) / 60_000)} min` : ""}` : p.status}${p.route ? ` on ${p.route}` : ""}${p.machine && p.machine !== "local" ? `, on the worker machine ${p.machine}` : ""} (run ${p.epoch})`,
        "",
        "Last steps:",
        ...(p.steps.length ? p.steps.map((s) => `  ${s}`) : ["  (none recorded)"]),
        "",
        "What it printed last:",
        ...(p.output.length ? p.output.map((l) => `  ${l}`) : ["  (nothing yet)"]),
        ...(p.told.length
          ? [
              "",
              "Messages:",
              ...p.told.map(
                (m) =>
                  `  ${local(m.at, "time")} ${m.delivered_at ? `delivered ${local(m.delivered_at, "time")}` : "waiting for its next step"}: ${m.text.slice(0, 160)}`,
              ),
            ]
          : []),
      ];
      return lines.join("\n");
    };
    if (!bool(a, "follow")) return out(show());
    for (;;) {
      process.stdout.write(`\x1bc${show()}\n`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  },
});
