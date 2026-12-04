// `radar logs [--follow] [--proc P] [--task id] [--level warn] [--json] [--lines 100]`: what Radar's processes logged.
import { defaultHome, ensureHome } from "../../lib/home.ts";
import { type Entry, followLogs, type Level, pretty, readLogs } from "../../lib/log.ts";
import { bool, flag, int } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "logs",
  help: "radar logs [--follow] [--proc P] [--task id] [--level warn] [--json] [--lines 100]",
  context: null, // it only reads the log files
  run: async (a) => {
    const home = ensureHome(defaultHome());
    const procF = flag(a, "proc");
    const taskF = flag(a, "task");
    const minLevel = (flag(a, "level") ?? "debug") as Level;
    const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
    const asJson = bool(a, "json");
    const color = Boolean(process.stdout.isTTY);
    const keep = (e: Entry) => (!procF || e.proc === procF) && (!taskF || e.task === taskF) && order[e.level] >= order[minLevel];
    const show = (e: Entry) => process.stdout.write(`${asJson ? JSON.stringify(e) : pretty(e, color)}\n`);
    const all = readLogs(home.logs).filter(keep);
    for (const e of all.slice(-(int(flag(a, "lines"), "--lines") ?? 100))) show(e);
    if (!bool(a, "follow")) return 0;
    return await followLogs(home.logs, (fresh) => {
      for (const e of fresh.filter(keep)) show(e);
    });
  },
});
