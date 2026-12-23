// `radar improve`: what Radar changed about itself, what waits for the person, and the person's limits on it (the
// level, pins, the exploration budget); `radar improve try` puts a version of a role on trial, and `history` is what's
// been tried on a role and what came of it. Setting a limit, and accepting or turning down a proposed change, is the
// person's: refused to agents by the module's permission rule and in code (src/evals/controls.ts, improve.ts).
import { bool, flag, flags, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { patchOf } from "../../cli/commands/role/shared.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { loadRole } from "../../roles/roles.ts";
import { explorationUse, monthSpend, routeList } from "../arms.ts";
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
import { type ArmStats, getExperiment, mayTry, runningExperiments, stopExperiment, tried, tryModels, tryRole } from "../experiments.ts";
import { historyText } from "../history.ts";
import { ANY_TYPE, acceptImprovement, type Improvement, listImprovements, rejectImprovement, revertImprovement } from "../improve.ts";
import { readStage, tryStage, where } from "../stages.ts";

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
/** What a change does, in a line: a configuration first, or a change to the role itself. */
const does = (i: Improvement) =>
  i.kind === "role"
    ? `${(JSON.parse(i.change ?? "{}") as { summary?: string }).summary ?? "a change to the role"}`
    : i.kind === "stage"
      ? `${i.after} runs ${where(readStage(i.change) ?? { stage: i.task_type, workflow: null })}, was ${i.before}`
      : `${i.after} first, was ${i.before}`;
const line = (i: Improvement) =>
  `  ${i.id}  ${i.role}${i.task_type === ANY_TYPE || i.kind === "stage" ? "" : ` (${i.task_type})`}: ${does(i)}  ${local(i.at)}\n     ${i.report}`;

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
        ...explorationUse(c.db).map(
          (u) =>
            `  ${u.account}: experiments used ${pct(u.share)} of its tokens over the last week (${k(u.tokens)} of ${k(u.total)})${u.tokens > u.budget * u.total ? `, over the ${pct(u.budget)} target: challengers get no more work there until it's back under` : ""}.`,
        ),
        ...(b.monthlyUsd === null ? [] : [`  This month on metered connections: $${monthSpend(c.db).toFixed(2)} of $${b.monthlyUsd}.`]),
        "",
        applied.length ? `In effect:\n${applied.map(line).join("\n")}` : "In effect: nothing; every role runs on its routes as written.",
        ...(testing.length
          ? [
              "",
              `Testing now (a share of the work, inside the budget):\n${testing.map((x) => `  ${x.experiment.id}  ${x.experiment.role}${x.experiment.task_type === ANY_TYPE ? "" : ` (${x.experiment.task_type})`}: ${tried(x.experiment)}, since ${local(x.experiment.started_at)}\n     so far ${armText(x.challenger)}; against ${armText(x.incumbent)}`).join("\n")}`,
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
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError("radar improve accept <id>");
    const i = acceptImprovement(c.db, c.actor, id, c.home);
    return out(`Applied ${i.id}: ${i.role}, ${does(i)}.`);
  },
});

export const improveReject = defineCommand({
  name: "improve reject",
  group: "agents",
  flags: ["why"],
  help: 'radar improve accept <id> | reject <id> [--why "…"]   decide a change Radar proposed (at level propose); yours to decide',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    if (!id) throw new UsageError('radar improve reject <id> [--why "…"]');
    const i = rejectImprovement(c.db, c.actor, id, flag(a, "why") ?? "");
    return out(`Turned down ${i.id}: ${i.role} stays as it is.`);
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
    const i = revertImprovement(c.db, c.actor, id, flag(a, "why") ?? "", c.home);
    return out(
      i.kind === "role"
        ? `Undid ${i.id}: ${i.role} has back what it changed.`
        : i.kind === "stage"
          ? `Undid ${i.id}: ${i.before} runs ${where(readStage(i.change) ?? { stage: i.task_type, workflow: null })} again.`
          : `Undid ${i.id}: ${i.role} tries ${i.before} first again.`,
    );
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
        `${imp.id}: ${imp.role}${imp.task_type === ANY_TYPE ? "" : ` (${imp.task_type} work)`}: ${does(imp)}. ${imp.status} ${local(imp.at)}${imp.ended_at ? `, ended ${local(imp.ended_at)} by ${imp.ended_by}${imp.why ? `: ${imp.why}` : ""}` : ""}.`,
        `  ${imp.report}`,
      );
    if (exp) {
      lines.push(
        `${exp.id}: ${tried(exp)} on ${exp.role}'s ${exp.task_type === ANY_TYPE ? "" : `${exp.task_type} `}work, from ${local(exp.started_at)}; ${exp.status}${exp.why ? `: ${exp.why}` : ""}.`,
      );
      if (exp.result) {
        const r = JSON.parse(exp.result) as { incumbent: ArmStats; challenger: ArmStats };
        lines.push(`  ${exp.challenger}: ${armText(r.challenger)}`, `  ${exp.incumbent}: ${armText(r.incumbent)}`);
      }
      if (exp.hypothesis) lines.push(`  Tried because: ${exp.hypothesis}${exp.proposed_by ? ` (${exp.proposed_by})` : ""}`);
    }
    return out(lines.join("\n"));
  },
});

export const improveTry = defineCommand({
  name: "improve try",
  text: { flags: ["prompt", "append-prompt"] },
  group: "agents",
  flags: [
    "description",
    "prompt",
    "append-prompt",
    "tier",
    "skills",
    "domains",
    "budget",
    "tools",
    "read-only",
    "commits",
    "mcp",
    "services",
    "why",
    "stage",
    "role",
    "against",
    "workflow",
    "models",
    "type",
  ],
  help: [
    `radar improve try <role> [--append-prompt "…"|--prompt|--description|--skills|--tools|--budget …] --why "…"
                                                  try one change to a role on some of its real work, against the role as
                                                  written; what wins is applied (or proposed) like any improvement`,
    `radar improve try <role> --models "<configuration> …" [--type docs] --why "…"
                                                  try other configurations for a role (best first) on some of its real
                                                  work, or one type of it, against the one it tries first now`,
    `radar improve try --stage <stage> --role <role> [--against <role>] [--workflow <name>] --why "…"
                                                  try another role on some of a stage's work, against what runs it now
                                                  (in one workflow's scope, or all work); the winner runs the stage`,
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const stage = flag(a, "stage");
    if (stage !== undefined) {
      const challenger = need(flag(a, "role") ?? a.pos[0], "the role to try (--role)");
      const e = tryStage(c.db, c.home, c.actor, {
        stage,
        challenger,
        against: flag(a, "against") ?? null,
        workflow: flag(a, "workflow") ?? null,
        hypothesis: flag(a, "why") ?? "",
        mayTry,
      });
      return out(
        `Trying ${tried(e)} (${e.id}) on some of the work, inside the exploration budget. It's decided when both have enough runs; radar improve history ${e.challenger} shows how it's going.`,
      );
    }
    const role = need(a.pos[0], "a role");
    const patch = patchOf(a);
    if (a.flags.has("models")) {
      if (Object.keys(patch).length || a.flags.has("append-prompt"))
        throw new UsageError("--models is tried on its own: one change at a time (a role change is its own radar improve try)");
      const routes = flags(a, "models").flatMap((m) => routeList(m));
      const e = tryModels(c.db, c.home, c.cfg, c.actor, { role, routes, type: flag(a, "type") ?? null, hypothesis: flag(a, "why") ?? "" });
      return out(
        `Trying ${tried(e)} (${e.id}) on some of ${role}'s ${e.task_type === ANY_TYPE ? "" : `${e.task_type} `}work, inside the exploration budget; no version of the role is written. It's decided when both have enough runs; radar improve why ${e.id} shows how it's going.`,
      );
    }
    if (a.flags.has("append-prompt")) {
      const more = (flag(a, "append-prompt") ?? "").trim();
      if (!more) throw new UsageError('--append-prompt "…" is the text to add to the role\'s prompt');
      patch.prompt = `${(patch.prompt ?? loadRole(c.home, role).body).trim()}\n\n${more}`;
    }
    if (patch.kind !== undefined) throw new UsageError("a role's kind isn't tried: radar role set changes it");
    if (!Object.keys(patch).length)
      throw new UsageError(
        'radar improve try <role> --append-prompt "…"|--prompt|--description|--skills|--tools|--budget|… --why "what it should improve"',
      );
    const e = tryRole(c.db, c.home, c.actor, { role, patch, hypothesis: flag(a, "why") ?? "" });
    return out(
      `Trying ${tried(e)} (${e.id}) on some of ${role}'s work, inside the exploration budget. It's decided when both have enough runs; radar improve history ${role} shows how it's going.`,
    );
  },
});

export const improveStop = defineCommand({
  name: "improve stop",
  group: "agents",
  flags: ["why"],
  help: 'radar improve stop <exp-…> --why "…"             stop an experiment; what it measured is kept, nothing changes',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const e = stopExperiment(c.db, c.actor, need(a.pos[0], "an experiment"), flag(a, "why") ?? "");
    return out(`Stopped ${e.id}: ${tried(e)}.`);
  },
});

export const improveHistory = defineCommand({
  name: "improve history",
  group: "agents",
  flags: ["limit"],
  help: "radar improve history <role> [--limit 20]       what's been tried on a role, why, what got better and worse, and how it ended",
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(historyText(c.db, need(a.pos[0], "a role"), Number(flag(a, "limit") ?? 20)).join("\n")),
});

export const IMPROVE_COMMANDS = [
  improveTry,
  improveStop,
  improveHistory,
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
