// `radar connect`: what Radar is connected to, and how each service is read (src/services/). `radar connect google` is
// in connect/; `radar services` on its own shows the same.
import { local } from "../../lib/time.ts";
import { allServices } from "../../services/index.ts";
import { checkService, optionOf, scheduleOf } from "../../services/service.ts";
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import type { Ctx } from "../context.ts";
import { out } from "../output.ts";
import { daysText } from "./services/shared.ts";

/** Each service: whether it's connected, when it's read, its options. */
export async function printServices(c: Ctx): Promise<number> {
  const sc = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor };
  const lines: string[] = [];
  for (const s of allServices(c.cfg)) {
    const row = await checkService(sc, s);
    const state =
      row.status === "connected"
        ? `connected${row.account ? ` as ${row.account}` : ""}`
        : row.status === "error"
          ? `not working: ${row.last_error} (${s.connect})`
          : `not connected: ${s.connect}`;
    const sch = scheduleOf(c.db, c.cfg, s);
    lines.push(`${s.id.padEnd(8)} ${state}`);
    if (s.sources.length)
      lines.push(
        `         read every ${sch.everyMins} min, ${daysText(sch.days)} ${sch.from}:00–${sch.to}:00${row.last_polled_at ? `; last read ${local(row.last_polled_at)}` : ""}`,
        ...s.sources.map((src) => `         ${src.id}: ${src.doc}`),
      );
    for (const o of s.options ?? [])
      lines.push(
        `         ${o.label.toLowerCase()}: ${o.choices.find((x) => x.value === optionOf(c.db, s, o.key))?.label} (radar services set ${s.id} --${o.key} ${o.choices.map((x) => x.value).join("|")})`,
      );
  }
  return out(lines.join("\n"));
}

export default defineCommand({
  name: "connect",
  help: "radar connect                    what Radar is connected to (also: radar services)",
  context: { proc: "connect", console: "off" },
  run: async (c, a) => {
    const service = a.pos[0];
    if (!service) return await printServices(c);
    throw new UsageError(`radar connect ${service}? Radar connects to: google (more to come)`);
  },
});
