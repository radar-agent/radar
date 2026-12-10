// `radar connect`: what Radar is connected to, and how each service is read (src/services/); `radar services` on its
// own shows the same. `radar connect <id>` runs that service's own setup.

import { UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import type { Ctx } from "../../cli/context.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { allServices, serviceById } from "../index.ts";
import { checkService, optionOf, scheduleOf } from "../service.ts";
import { asUsage, serviceCtx, terminalIO } from "./actions.ts";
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
  help: [
    "radar connect                    what Radar is connected to (also: radar services)",
    "radar connect <service>          connect one (google, slack, intercom…): walks you through it, then checks it",
  ],
  context: { proc: "connect", console: "off" },
  run: async (c, a) => {
    const id = a.pos[0];
    if (!id) return await printServices(c);
    const s = serviceById(id, c.cfg);
    if (!s)
      throw new UsageError(
        `radar connect ${id}? Radar connects to: ${allServices(c.cfg)
          .map((x) => x.id)
          .join(", ")}`,
      );
    if (!s.setup) return out(`${s.name}: ${s.connect}`);
    const setup = s.setup;
    const said = await asUsage(() => setup(serviceCtx(c), terminalIO));
    const row = await checkService(serviceCtx(c), s);
    return out(row.status === "error" ? `${said}\n\nBut its check failed: ${row.last_error}` : said);
  },
});
