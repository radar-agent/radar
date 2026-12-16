// The fit module's commands, at the end of `radar help`'s models section: the kinds and facets a ticket is scored on,
// scoring one (again), a ticket's profile and outcome, the report, and the reference set.
import { bool, flag, sinceFlag, UsageError } from "../cli/args.ts";
import { type Command, defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { local } from "../lib/time.ts";
import { difficultyFacets, workKinds } from "../tasks/rubric.ts";
import { getTicket } from "../tasks/tickets.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as reference from "./data/fit-reference.ts";
import { gradeDue, LABEL, WEIGHTS } from "./outcome.ts";
import { FitError, minutesText, parseFacets, parseMinutes, profileLine, type Scoring, score } from "./profile.ts";
import { driftText, freeze, rescore } from "./reference.ts";
import { fitReport, fitReportText } from "./report.ts";

/** Runs `f`, turning what the module refuses into a usage error the person reads. */
const usage = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof FitError) throw new UsageError(e.message);
    throw e;
  }
};

/** A scoring from `--kind`, `--facets` and `--size`. */
export function scoringOf(v: { kind?: unknown; facets?: unknown; size?: unknown }): Scoring {
  return {
    ...(typeof v.kind === "string" && v.kind ? { kind: v.kind } : {}),
    ...(typeof v.facets === "string" && v.facets ? { facets: parseFacets(v.facets) } : {}),
    ...(typeof v.size === "string" && v.size ? { minutes: parseMinutes(v.size) } : {}),
  };
}

const kinds = defineCommand({
  name: "fit kinds",
  group: "models",
  help: "radar fit kinds                 the kinds of work and the facets a ticket is scored on, with each kind's anchors",
  context: { proc: "cli" },
  flags: ["json"],
  run: (_c, a) => {
    if (bool(a, "json")) return out(JSON.stringify({ kinds: workKinds(), facets: difficultyFacets() }, null, 2));
    return out(
      [
        "Kinds of work (--kind), each with work at points of the difficulty scale:",
        ...workKinds().flatMap((k) => [`  ${k.id}: ${k.doc}`, ...k.anchors.map(([d, text]) => `    ${String(d).padStart(3)}  ${text}`)]),
        "",
        "Facets of difficulty (--facets name=0..5,…; one not given counts as its usual):",
        ...difficultyFacets().map((f) => `  ${f.id} (usual ${f.usual}): ${f.asks}`),
        "",
        "Size (--size): an expert's time for the whole of it, 45m, 2h, 1h30m.",
      ].join("\n"),
    );
  },
});

const scoreCmd = defineCommand({
  name: "fit score",
  group: "models",
  help: 'radar fit score <ticket> [--kind k] [--facets a=n,…] [--size 2h] [--why "…"]   score a ticket again (when a plan lands, or what it is turns out different); the old profile is kept',
  context: { proc: "cli" },
  flags: ["kind", "facets", "size", "why", "json"],
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError('radar fit score <ticket> [--kind k] [--facets a=n,…] [--size 2h] [--why "…"]');
    const s = usage(() => scoringOf({ kind: flag(a, "kind"), facets: flag(a, "facets"), size: flag(a, "size") }));
    if (!Object.keys(s).length) throw new UsageError("give at least one of --kind, --facets, --size");
    const p = usage(() => score(c.db, c.actor, id, s, { why: flag(a, "why") ?? null }));
    if (bool(a, "json")) return out(JSON.stringify(p, null, 2));
    return out(`${id}: ${profileLine(p)}`);
  },
});

const partText = (v: unknown) => (v === 1 ? "yes" : v === 0 ? "no" : v === "pending" ? "pending" : "n/a");

const show = defineCommand({
  name: "fit show",
  group: "models",
  help: "radar fit show <ticket>         a ticket's profile (every scoring) and how its work went",
  context: { proc: "cli" },
  flags: ["json"],
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError("radar fit show <ticket>");
    if (!getTicket(c.db, id)) throw new UsageError(`no ticket ${id}`);
    const hist = profiles.history(c.db, id);
    const o = outcomes.get(c.db, id, LABEL);
    if (bool(a, "json")) return out(JSON.stringify({ profiles: hist, outcome: o ?? null }, null, 2));
    const lines: string[] = [];
    const now = hist.at(-1);
    if (now) {
      lines.push(`${id}: ${profileLine(now)}`);
      lines.push(
        `  facets: ${
          difficultyFacets()
            .map((f) => `${f.id} ${now.facets[f.id] ?? `${f.usual} (usual)`}`)
            .join(", ") || "none"
        }`,
      );
      lines.push("  scored:");
      for (const p of hist)
        lines.push(`    ${local(p.at)}  ${profileLine(p)}  by ${p.by} (${p.source}, ${p.scorer})${p.why ? `: ${p.why}` : ""}`);
    } else lines.push(`${id} has no profile: radar fit score ${id} --kind … --facets … --size …`);
    if (o) {
      lines.push(
        `  outcome (${o.label}): grade ${o.grade.toFixed(2)}, ${o.pass ? "pass" : "fail"}${o.pending ? " so far (a part is pending)" : ""}; ${o.runs} run(s)${o.route ? `, first on ${o.route}` : ""}${o.minutes !== null ? `, ${minutesText(o.minutes)} of runs` : ""}`,
        `    ${(Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).map((k) => `${k.replace("_", " ")} ${partText(o.parts[k])}`).join(" · ")}`,
      );
      if (Object.keys(o.facts).length) lines.push(`    from: ${JSON.stringify(o.facts)}`);
    } else lines.push("  outcome: not graded (it hasn't ended, or no worker ran it)");
    return out(lines.join("\n"));
  },
});

const report = defineCommand({
  name: "fit report",
  group: "models",
  help: "radar fit report [--since 30d|all]   outcomes by kind and difficulty band, and by size, and how well difficulty predicted them",
  context: { proc: "cli" },
  flags: ["since", "json"],
  run: (c, a) => {
    const s = flag(a, "since") ?? "30d";
    let from = 0;
    try {
      from = sinceFlag(s);
    } catch {
      throw new UsageError("--since takes a duration (30d, 24h) or all");
    }
    gradeDue(c.db);
    const r = fitReport(c.db, from);
    if (bool(a, "json")) return out(JSON.stringify(r, null, 2));
    return out(fitReportText(r));
  },
});

const freezeCmd = defineCommand({
  name: "fit reference freeze",
  group: "models",
  help: "radar fit reference freeze [--n 80] [--replace]   freeze the reference set: finished, profiled tickets across kinds and difficulty",
  context: { proc: "cli" },
  flags: ["n", "replace", "json"],
  run: (c, a) => {
    const n = flag(a, "n") !== undefined ? Number(flag(a, "n")) : undefined;
    if (n !== undefined && !Number.isInteger(n)) throw new UsageError("--n takes a whole number");
    gradeDue(c.db);
    const rows = usage(() => freeze(c.db, c.actor, { ...(n !== undefined ? { n } : {}), replace: bool(a, "replace") }));
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    const by = new Map<string, number>();
    for (const r of rows) by.set(r.kind, (by.get(r.kind) ?? 0) + 1);
    return out(
      `Froze ${rows.length} ticket(s) as the reference set: ${[...by].map(([k, n]) => `${n} ${k}`).join(", ")}. radar fit reference rescore says how far a new scorer moves them.`,
    );
  },
});

const rescoreCmd = defineCommand({
  name: "fit reference rescore",
  group: "models",
  help: "radar fit reference rescore     score the reference set with the current scorer: the mean shift and rank correlation, and whether that's drift",
  context: { proc: "cli" },
  flags: ["json"],
  run: (c, a) => {
    const d = rescore(c.db);
    if (bool(a, "json")) return out(JSON.stringify(d, null, 2));
    out(driftText(d));
    return d.drifted ? 1 : 0;
  },
});

const list = defineCommand({
  name: "fit reference",
  group: "models",
  help: "radar fit reference             the reference set: each ticket's kind, difficulty, outcome and accepted change",
  context: { proc: "cli" },
  flags: ["json"],
  run: (c, a) => {
    const rows = reference.all(c.db);
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    if (!rows.length) return out("No reference set yet: radar fit reference freeze [--n 80].");
    return out(
      [
        `${rows.length} ticket(s), frozen ${local(Math.min(...rows.map((r) => r.frozen_at)))}:`,
        ...rows.map(
          (r) =>
            `  ${r.ticket} ${r.kind.padEnd(9)} difficulty ${String(r.difficulty).padStart(3)}  grade ${r.grade.toFixed(2)}  ${r.diff ?? "-"}  ${r.title.slice(0, 60)}`,
        ),
      ].join("\n"),
    );
  },
});

export const FIT_COMMANDS: Command[] = [kinds, scoreCmd, show, report, list, freezeCmd, rescoreCmd];
