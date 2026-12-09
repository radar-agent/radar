// `radar improve`: what Radar changed about itself, what waits for the person, and the person's limits on it (the
// level, pins, the exploration budget). Setting a limit, and accepting or turning down a proposed change, is the
// person's: refused to agents by the module's permission rule and in code (src/evals/controls.ts, improve.ts).
import { bool, flag, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import {
  ALL,
  budget,
  clearLevel,
  controlRows,
  type Level,
  levelFor,
  levelName,
  parseLevel,
  pin,
  setBudget,
  setLevel,
} from "../controls.ts";
import { type ArmStats, getExperiment, runningExperiments } from "../experiments.ts";
import { ANY_TYPE, acceptImprovement, type Improvement, listImprovements, rejectImprovement, revertImprovement } from "../improve.ts";

const MEANS: Record<Level, string> = {
  0: "off (Radar changes nothing about how roles run)",
  1: "propose (Radar puts each change it finds in front of you first)",
  2: "apply (Radar applies what wins and tells you, with the numbers)",
};

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));
/** One arm's numbers in a line. */
const armText = (a: ArmStats) =>
  `${a.runs} runs, handed back ${a.back}/${a.back + a.failed}, ${k(a.tokens)} tokens and ${a.minutes.toFixed(0)} min a run`;

const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const line = (i: Improvement) =>
  `  ${i.id}  ${i.role}${i.task_type === ANY_TYPE ? "" : ` (${i.task_type})`}: ${i.after} first, was ${i.before}  ${local(i.at)}\n     ${i.report}`;

export const improve = defineCommand({
  name: "improve",
  group: "agents",
  flags: ["json"],
  help: "radar improve                                   what Radar changed about how roles run, what waits for you, and your limits",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const all = listImprovements(c.db, 50);
    const b = budget(c.db);
    const rows = controlRows(c.db).filter((r) => r.role !== ALL);
    if (bool(a, "json"))
      return out(JSON.stringify({ level: levelName(levelFor(c.db, ALL)), roles: rows, budget: b, improvements: all }, null, 2));
    const applied = all.filter((i) => i.status === "applied");
    const proposed = all.filter((i) => i.status === "proposed");
    const undone = all.filter((i) => i.status === "reverted").slice(0, 5);
    const testing = runningExperiments(c.db);
    out(
      [
        `Improving itself, every role: ${MEANS[levelFor(c.db, ALL)]}.`,
        ...rows.map(
          (r) =>
            `  ${r.role}: ${r.level === null ? "every role's level" : MEANS[r.level as Level]}${r.pinned ? ", pinned (its routes stay as you wrote them)" : ""}`,
        ),
        `Exploration budget: ${pct(b.share)} of each connection's use${b.monthlyUsd === null ? ", no monthly cap" : `, at most $${b.monthlyUsd} a month on metered connections`}.`,
        "",
        applied.length ? `In effect:\n${applied.map(line).join("\n")}` : "In effect: nothing; every role runs on its routes as written.",
        ...(testing.length
          ? [
              "",
              `Testing now (a share of the work, inside the budget):\n${testing.map((x) => `  ${x.experiment.id}  ${x.experiment.role} (${x.experiment.task_type}): ${x.experiment.challenger} against ${x.experiment.incumbent}, since ${local(x.experiment.started_at)}\n     so far ${armText(x.challenger)}; against ${armText(x.incumbent)}`).join("\n")}`,
            ]
          : []),
        ...(proposed.length ? ["", `Waiting for you (radar improve accept|reject <id>):\n${proposed.map(line).join("\n")}`] : []),
        ...(undone.length ? ["", `Undone lately:\n${undone.map((i) => `${line(i)}\n     undone: ${i.why ?? ""}`).join("\n")}`] : []),
        "",
        'Undo one: radar improve revert <id> --why "…". Keep a role as you wrote it: radar improve pin <role>.',
      ].join("\n"),
    );
    return 0;
  },
});

export const improveLevel = defineCommand({
  name: "improve level",
  group: "agents",
  flags: ["role"],
  help: "radar improve level off|propose|apply [--role R]  how far Radar may change how roles run (default: apply); yours to set",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const word = a.pos[0];
    const role = flag(a, "role") ?? ALL;
    if (word === "default" && role !== ALL) {
      clearLevel(c.db, c.actor, role);
      return out(`${role} follows every role's level again: ${MEANS[levelFor(c.db, role)]}.`);
    }
    const level = word === undefined ? null : parseLevel(word);
    if (level === null) throw new UsageError("radar improve level off|propose|apply [--role R] (default --role R: follow every role's)");
    setLevel(c.db, c.actor, level, role);
    return out(`${role === ALL ? "Every role" : role}: ${MEANS[level]}.`);
  },
});

const pinCommand = (on: boolean) =>
  defineCommand({
    name: on ? "improve pin" : "improve unpin",
    group: "agents",
    flags: [],
    help: on
      ? "radar improve pin|unpin <role>                  keep a role's routes as you wrote them, or let Radar improve them again"
      : undefined,
    context: { proc: "cli", console: "info" },
    run: (c, a) => {
      const role = a.pos[0];
      if (!role) throw new UsageError(`radar improve ${on ? "pin" : "unpin"} <role>`);
      pin(c.db, c.actor, role, on);
      return out(
        on
          ? `${role} is pinned: Radar still measures it, and never changes its configuration.`
          : `${role} is unpinned: ${MEANS[levelFor(c.db, role)]}.`,
      );
    },
  });
export const improvePin = pinCommand(true);
export const improveUnpin = pinCommand(false);

/** "10%" or "0.1" as a share. */
function share(s: string): number {
  const m = /^(\d+(?:\.\d+)?)(%?)$/.exec(s.trim());
  if (!m) throw new UsageError("--share is a percentage, like 10%");
  const n = Number(m[1]);
  return m[2] || n > 1 ? n / 100 : n;
}

export const improveBudget = defineCommand({
  name: "improve budget",
  group: "agents",
  flags: ["share", "monthly-usd"],
  help: "radar improve budget [--share 10%] [--monthly-usd 50|none]   what experiments may use; yours to set",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const s = flag(a, "share");
    const m = flag(a, "monthly-usd");
    if (s === undefined && m === undefined) throw new UsageError("radar improve budget [--share 10%] [--monthly-usd 50|none]");
    let monthlyUsd: number | null | undefined;
    if (m !== undefined) {
      monthlyUsd = m === "none" ? null : Number(m);
      if (monthlyUsd !== null && !Number.isFinite(monthlyUsd)) throw new UsageError("--monthly-usd is dollars, or none");
    }
    setBudget(c.db, c.actor, { ...(s !== undefined ? { share: share(s) } : {}), ...(monthlyUsd !== undefined ? { monthlyUsd } : {}) });
    const b = budget(c.db);
    return out(
      `Experiments may use ${pct(b.share)} of each connection's use${b.monthlyUsd === null ? ", with no monthly cap" : `, and at most $${b.monthlyUsd} a month on metered connections`}.`,
    );
  },
});

export const improveAccept = defineCommand({
  name: "improve accept",
  group: "agents",
  flags: [],
  help: 'radar improve accept|reject <id> [--why "…"]     decide a change Radar proposed (at level propose); yours to decide',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError("radar improve accept <id>");
    const i = acceptImprovement(c.db, c.actor, id);
    return out(`Applied ${i.id}: ${i.role} tries ${i.after} first.`);
  },
});

export const improveReject = defineCommand({
  name: "improve reject",
  group: "agents",
  flags: ["why"],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError('radar improve reject <id> [--why "…"]');
    const i = rejectImprovement(c.db, c.actor, id, flag(a, "why") ?? "");
    return out(`Turned down ${i.id}: ${i.role} stays on ${i.before}.`);
  },
});

export const improveRevert = defineCommand({
  name: "improve revert",
  group: "agents",
  flags: ["why"],
  help: 'radar improve revert <id> --why "…"              undo a change Radar applied: the role goes back to what it tried before',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError('radar improve revert <id> --why "…"');
    const i = revertImprovement(c.db, c.actor, id, flag(a, "why") ?? "");
    return out(`Undid ${i.id}: ${i.role} tries ${i.before} first again.`);
  },
});

export const improveWhy = defineCommand({
  name: "improve why",
  group: "agents",
  flags: ["json"],
  help: "radar improve why <imp-…|exp-…>                 a change or a test: what was tried, the numbers, how it ended",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError("radar improve why <imp-…|exp-…>");
    const imp = id.startsWith("imp-") ? listImprovements(c.db, 10_000).find((i) => i.id === id) : undefined;
    const exp = getExperiment(c.db, imp?.experiment ?? id);
    if (!imp && !exp) throw new UsageError(`no change or test ${id} (radar improve lists them)`);
    if (bool(a, "json")) return out(JSON.stringify({ improvement: imp ?? null, experiment: exp ?? null }, null, 2));
    const lines: string[] = [];
    if (imp)
      lines.push(
        `${imp.id}: ${imp.role}${imp.task_type === ANY_TYPE ? "" : ` (${imp.task_type} work)`} tries ${imp.after} first, was ${imp.before}. ${imp.status} ${local(imp.at)}${imp.ended_at ? `, ended ${local(imp.ended_at)} by ${imp.ended_by}${imp.why ? `: ${imp.why}` : ""}` : ""}.`,
        `  ${imp.report}`,
      );
    if (exp) {
      lines.push(
        `${exp.id}: ${exp.challenger} against ${exp.incumbent} on ${exp.role}'s ${exp.task_type} work, from ${local(exp.started_at)}; ${exp.status}${exp.why ? `: ${exp.why}` : ""}.`,
      );
      if (exp.result) {
        const r = JSON.parse(exp.result) as { incumbent: ArmStats; challenger: ArmStats };
        lines.push(`  ${exp.challenger}: ${armText(r.challenger)}`, `  ${exp.incumbent}: ${armText(r.incumbent)}`);
      }
    }
    return out(lines.join("\n"));
  },
});

export const IMPROVE_COMMANDS = [
  improve,
  improveLevel,
  improvePin,
  improveUnpin,
  improveBudget,
  improveAccept,
  improveReject,
  improveRevert,
  improveWhy,
];
