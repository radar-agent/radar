// `radar events`: what needs the lead since it last looked (src/lead/wake.ts).

import { LEAD_NEWS_KINDS, takeNews } from "../../lead/wake.ts";
import { local, parseWhen } from "../../lib/time.ts";
import { bool, flag, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

/** A comma-separated list of news kinds, each checked against the kinds there are. */
function kinds(v: string | undefined, name: string): string[] | null {
  if (!v) return null;
  const list = v
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const bad = list.filter((k) => !(LEAD_NEWS_KINDS as readonly string[]).includes(k));
  if (bad.length)
    throw new UsageError(
      `${name}: ${bad.join(", ")} isn't news, so radar events never shows it. To look it up in the event log: radar get event --kind ${bad[0]} [--ticket <id>]. News kinds: ${LEAD_NEWS_KINDS.join(", ")}`,
    );
  return list;
}

export default defineCommand({
  name: "events",
  help: "radar events [--wait] [--timeout 30m] [--kinds a,b | --skip-kinds a,b] [--peek]   what needs the lead since it last looked (workers back, failed, asking); --kinds/--skip-kinds choose what ends a wait",
  context: { proc: "events", console: "off" },
  flags: ["wait", "timeout", "kinds", "skip-kinds", "peek"],
  unknownFlag:
    "It shows only what's new since the lead last looked; to search the event log, radar get event [--kind config_updated] [--actor …] [--ticket …]",
  run: async (c, a) => {
    const timeout = flag(a, "timeout");
    const until = timeout ? parseWhen(timeout.startsWith("P") ? timeout : `PT${timeout.toUpperCase()}`, "--timeout") : null; // 30m, 2h, or PT30M
    const items = await takeNews(c.db, c.cfg.askLeadMs, {
      wait: bool(a, "wait"),
      peek: bool(a, "peek"),
      until,
      kinds: kinds(flag(a, "kinds"), "--kinds"),
      skip: kinds(flag(a, "skip-kinds"), "--skip-kinds"),
    });
    return out(items.length ? items.map((i) => `${local(i.at, "time")}  ${i.text}`).join("\n") : "Nothing new since the lead last looked.");
  },
});
