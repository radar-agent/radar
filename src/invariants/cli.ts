// The invariants module's commands: `radar eval invariants` (Radar's own processes against its rules, in the event log) and
// `radar eval ack` (the person has seen a broken invariant). Both go at the end of `radar help`'s agents section.
import { bool, flag, flags, sinceFlag, UsageError } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { local } from "../lib/time.ts";
import { acknowledgeInvariants } from "./acks.ts";
import { allInvariants, checkInvariants, type Violation } from "./invariants.ts";

export const evalInvariants = defineCommand({
  name: "eval invariants",
  group: "agents",
  help: "radar eval invariants [--since 24h|all] [--only id,id]   check Radar's own processes against its rules, in the event log",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const s = flag(a, "since") ?? "24h";
    let from = 0;
    if (s !== "all") {
      try {
        from = sinceFlag(s);
      } catch {
        throw new UsageError("--since takes a duration (24h, 7d, 90m) or all");
      }
    }
    const found = checkInvariants(c.db, from, flags(a, "only"), c.cfg);
    if (bool(a, "json")) return out(JSON.stringify(found, null, 2));
    const by = new Map<string, Violation[]>();
    for (const x of found) by.set(x.invariant, [...(by.get(x.invariant) ?? []), x]);
    const lines = allInvariants()
      .filter((i) => !flags(a, "only").length || flags(a, "only").includes(i.id))
      .map((i) => {
        const vs = by.get(i.id) ?? [];
        return [
          `${vs.length ? "✗" : "✓"} ${i.id}: ${i.says}`,
          ...vs.slice(0, 5).map((x) => `    ${local(x.at)}  ${x.what}`),
          ...(vs.length > 5 ? [`    … and ${vs.length - 5} more`] : []),
        ].join("\n");
      });
    lines.push(
      "",
      found.length
        ? `${found.length} violation(s) since ${s === "all" ? "the start" : local(from)}.`
        : `No violations since ${s === "all" ? "the start" : local(from)}.`,
    );
    out(lines.join("\n"));
    return found.length ? 1 : 0;
  },
});

// The person's only: refused to agents by the module's permission rule and by acknowledgeInvariants.
export const evalAck = defineCommand({
  name: "eval ack",
  group: "agents",
  help: "radar eval ack <invariant>… | --all            you've seen a broken invariant: Home stops listing it until it breaks again",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const all = bool(a, "all");
    if (!all && !a.pos.length) throw new UsageError("radar eval ack <invariant>… | --all");
    const acked = acknowledgeInvariants(c.db, c.actor, all ? "all" : a.pos.map((invariant) => ({ invariant })));
    if (bool(a, "json")) return out(JSON.stringify(acked, null, 2));
    if (!acked.length) return out("Nothing to acknowledge: every break of those is acknowledged already.");
    out(
      [
        ...acked.map((x) => `Acknowledged ${x.invariant}: its breaks through ${local(x.through)}.`),
        "Home shows it again if it breaks after that; radar eval invariants and the event log keep every break.",
      ].join("\n"),
    );
    return 0;
  },
});
