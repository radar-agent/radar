// `radar services set <id> [--days …] [--from …] [--to …] [--every …] [--<option> <value>]`: when a service is read,
// and its options (codex's sign-in, what agents may do with an MCP server).
import { optionOf, ServiceError, scheduleOf, setOption, setSchedule } from "../../../services/service.ts";
import { flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { daysText, parseDays, serviceArg } from "./shared.ts";

export default defineCommand({
  name: "services set",
  help: [
    "radar services set <id> [--days mon-fri|1,2,3] [--from 8] [--to 18] [--every 60]   when it's read (local time, minutes)",
    "radar services set codex --auth auto|chatgpt|key|off   how the review gate's Codex signs in",
    "radar services set <name> --access full|read|off   what agents may do with it (read: the policy refuses changes)",
  ],
  context: { proc: "services", console: "off" },
  run: (c, a) => {
    const s = serviceArg(c.cfg, "set", a.pos[0]);
    const p: Record<string, unknown> = {};
    if (flag(a, "days")) p.days = parseDays(flag(a, "days") as string);
    for (const k of ["from", "to", "every"] as const) if (flag(a, k)) p[k === "every" ? "everyMins" : k] = Number(flag(a, k));
    const opts = (s.options ?? []).filter((o) => flag(a, o.key));
    if (!Object.keys(p).length && !opts.length)
      throw new UsageError(
        s.options?.length
          ? `radar services set ${s.id} ${s.options.map((o) => `--${o.key} <${o.choices.map((x) => x.value).join("|")}>`).join(" ")}`
          : "radar services set <id> --days … --from … --to … --every …",
      );
    try {
      for (const o of opts) setOption(c.db, c.actor, s, o.key, flag(a, o.key) as string);
      if (Object.keys(p).length) setSchedule(c.db, c.actor, s, p);
    } catch (e) {
      if (e instanceof ServiceError) throw new UsageError(e.message);
      throw e;
    }
    if (!Object.keys(p).length)
      return out(
        opts
          .map((o) => `${s.name} ${o.label.toLowerCase()}: ${o.choices.find((x) => x.value === optionOf(c.db, s, o.key))?.label}`)
          .join("\n"),
      );
    const sch = scheduleOf(c.db, c.cfg, s);
    return out(`${s.name} is read every ${sch.everyMins} minutes on ${daysText(sch.days)}, ${sch.from}:00–${sch.to}:00 your time.`);
  },
});
