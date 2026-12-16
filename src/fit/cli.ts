// The fit module's commands, at the end of `radar help`'s models section: the kinds and facets a ticket is scored on,
// scoring one (again), a ticket's profile and outcome, the report, and the reference set.
import { bool, flag, sinceFlag, UsageError } from "../cli/args.ts";
import { type Command, defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { ABILITY_PRIORS, MODEL_FACTS } from "../harness/priors.ts";
import { local } from "../lib/time.ts";
import { difficultyFacets, workKinds } from "../tasks/rubric.ts";
import { getTicket } from "../tasks/tickets.ts";
import {
  byFit,
  ceiling20,
  ceilingOf,
  horizon20,
  latestFit,
  loggedDecisions,
  refit,
  refreshSources,
  resolveModel,
  snips,
} from "./abilities.ts";
import type { AbilityRow } from "./data/fit-abilities.ts";
import * as factsTable from "./data/fit-facts.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import * as priorsTable from "./data/fit-priors.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as reference from "./data/fit-reference.ts";
import * as sources from "./data/fit-sources.ts";
import { prefer } from "./ips.ts";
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

const signed = (n: number) => `${n >= 0 ? "+" : ""}${n}`;
const r0 = (n: number) => String(Math.round(n));
/** Where an ability came from, in words: `prior: Epoch AI; 34 runs here`. */
function fromText(a: AbilityRow): string {
  const labels = new Map([...ABILITY_PRIORS.list(), ...MODEL_FACTS.list()].map((s) => [s.id, s.label]));
  const prior = a.prior ? `prior: ${a.prior.sources.map((s) => labels.get(s) ?? s).join(", ")}` : "no prior";
  const model = a.model_runs > a.runs ? ` (${a.model_runs} of its model)` : "";
  return `${prior}; ${a.runs} run${a.runs === 1 ? "" : "s"} here${model}`;
}
/** A row of `radar fit abilities`. */
const abilityLine = (a: AbilityRow) =>
  `  ${a.route.padEnd(42)} ceiling ${r0(ceilingOf(a)).padStart(3)} ±${r0(a.sd).padEnd(2)} (p20 ${r0(ceiling20(a)).padStart(3)})   horizon ${r0(a.horizon).padStart(3)} ±${r0(a.horizon_sd).padEnd(2)} (p20 ${r0(horizon20(a))}, ${minutesText(2 ** (Math.max(0, a.horizon) / 10))})   ${fromText(a)}`;

const abilities = defineCommand({
  name: "fit abilities",
  group: "models",
  help: "radar fit abilities [--kind k] [--refit]   each configuration's ceiling and horizon per kind of work, with uncertainty and where they came from (advisory)",
  context: { proc: "cli" },
  flags: ["kind", "refit", "json"],
  run: (c, a) => {
    const kind = flag(a, "kind");
    if (kind && !workKinds().some((k) => k.id === kind)) throw new UsageError(`no kind ${kind} (radar fit kinds)`);
    if (bool(a, "refit") || !latestFit(c.db)) {
      gradeDue(c.db);
      refit(c.db, c.cfg, { actor: c.actor });
    }
    const got = latestFit(c.db);
    if (!got) return out("No fit yet.");
    const rows = got.abilities.filter((r) => !kind || r.kind === kind);
    if (bool(a, "json"))
      return out(
        JSON.stringify(
          { fit: got.fit, abilities: rows.map((r) => ({ ...r, ceiling: ceilingOf(r), ceiling20: ceiling20(r), horizon20: horizon20(r) })) },
          null,
          2,
        ),
      );
    const f = got.fit;
    const lines = [
      `Abilities as of ${local(f.at)}, from ${f.outcomes} graded outcome(s); ${f.shift === null ? "public priors not yet calibrated on Radar's runs, so they count half" : `public priors shifted ${signed(f.shift)} to match Radar's runs`}.`,
      "Ceiling: the difficulty it does 80% of the time; horizon: the size it does 80% of the time; ± one standard deviation; p20: the 20th percentile, what choosing leans on.",
    ];
    if (!rows.length) lines.push("", "No configurations: none has run profiled work, and no role lists one (radar models route).");
    for (const k of [...new Set(rows.map((r) => r.kind))]) {
      lines.push("", k);
      for (const r of rows.filter((x) => x.kind === k).sort((x, y) => y.ability - x.ability || x.route.localeCompare(y.route)))
        lines.push(abilityLine(r));
    }
    lines.push("", "Advisory: no run's configuration is chosen by these yet. radar fit priors shows the public evidence behind them.");
    return out(lines.join("\n"));
  },
});

const priorsCmd = defineCommand({
  name: "fit priors",
  group: "models",
  help: "radar fit priors [--model m]   the public sources of priors and model facts, when each was read, and what they say about a model",
  context: { proc: "cli" },
  flags: ["model", "json"],
  run: (c, a) => {
    const model = flag(a, "model");
    const facts = factsTable.all(c.db);
    if (model) {
      const id = resolveModel(model, facts);
      const p = priorsTable.ofModel(c.db, id);
      const f = factsTable.ofModel(c.db, id);
      if (bool(a, "json")) return out(JSON.stringify({ model: id, priors: p, facts: f }, null, 2));
      if (!p.length && !f.length)
        return out(`No source names ${model} (as ${id}): it gets no prior, and Radar's runs alone say what it can do.`);
      return out(
        [
          `${model}${id !== model ? ` (${id})` : ""}:`,
          ...p.map(
            (r) =>
              `  ${r.benchmark} (${r.source}): ${r.axis}${r.kind === "*" ? "" : ` at ${r.kind}`} ${r.mean} from ${Number(r.score.toFixed(3))}, worth ${r.weight} runs${r.flags.length ? `, discounted: ${r.flags.join(", ")}` : ""}; measured ${local(r.measured_at, "date")}`,
          ),
          ...f.map((r) => `  facts (${r.source}): ${JSON.stringify(r.facts)}`),
        ].join("\n"),
      );
    }
    const rows = sources.all(c.db);
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    const all = [...ABILITY_PRIORS.list().map((s) => ({ s, what: "priors" })), ...MODEL_FACTS.list().map((s) => ({ s, what: "facts" }))];
    const priors = priorsTable.all(c.db);
    return out(
      [
        "Sources (read once a day by the conductor; radar fit priors refresh reads them now):",
        ...all.map(({ s, what }) => {
          const r = rows.find((x) => x.id === s.id);
          const state = !r
            ? "never read"
            : r.error
              ? `failed ${local(r.tried_at)}: ${r.error}${r.fetched_at ? `; last read ${local(r.fetched_at)}` : ""}`
              : `read ${local(r.tried_at)}, ${r.rows} ${what === "priors" ? "prior(s)" : "model(s)"}`;
          const credit = "credit" in s && s.credit ? ` (${s.credit})` : "";
          return `  ${s.label} (${what}): ${state}${credit}`;
        }),
        "",
        `${new Set(priors.map((p) => p.model)).size} model(s) with priors, ${new Set(facts.map((f) => f.model)).size} with facts. A model no source names gets no prior. radar fit priors --model <model> shows one.`,
      ].join("\n"),
    );
  },
});

const refreshCmd = defineCommand({
  name: "fit priors refresh",
  group: "models",
  help: "radar fit priors refresh       read the public sources of priors and model facts now, and fit abilities again",
  context: { proc: "cli" },
  flags: ["json"],
  run: async (c, a) => {
    const got = await refreshSources(c.db, globalThis.fetch);
    gradeDue(c.db);
    const f = refit(c.db, c.cfg, { actor: c.actor });
    if (bool(a, "json")) return out(JSON.stringify({ sources: got, fit: f.fit }, null, 2));
    out(
      [
        ...got.map((g) => `  ${g.id}: ${g.error ? `failed: ${g.error}` : `${g.rows} ${g.what === "priors" ? "prior(s)" : "model(s)"}`}`),
        `Fit again: ${f.abilities.length} configuration × kind row(s). radar fit abilities shows them.`,
      ].join("\n"),
    );
    return got.some((g) => g.error) ? 1 : 0;
  },
});

const compare = defineCommand({
  name: "fit compare",
  group: "models",
  help: "radar fit compare [--prefer <configuration>] [--since 90d]   judge choosing by the fit (or always preferring one configuration) against the logged choices, without running it",
  context: { proc: "cli" },
  flags: ["prefer", "since", "json"],
  run: (c, a) => {
    const since = sinceFlag(flag(a, "since") ?? "90d");
    const want = flag(a, "prefer");
    const fit = latestFit(c.db);
    if (!want && !fit) throw new UsageError("no fit yet: radar fit abilities --refit");
    const logged = loggedDecisions(c.db, since);
    const policy = want ? prefer(want) : byFit(fit?.abilities ?? []);
    const e = snips(logged, policy);
    if (bool(a, "json")) return out(JSON.stringify({ policy: want ? `prefer ${want}` : "fit", ...e }, null, 2));
    const pct = (n: number | null) => (n === null ? "-" : `${Math.round(100 * n)}%`);
    return out(
      [
        `${e.decisions} logged decision(s) with a graded outcome${e.unknown ? ` (${e.unknown} more whose chance isn't known, left out)` : ""}: ${pct(e.logged)} passed as chosen.`,
        `${want ? `Always preferring ${want}` : "Choosing by the fit"}: ${pct(e.estimate)} estimated, from ${e.matched} decision(s) it would have made as logged (effective sample ${e.ess.toFixed(1)}).`,
        e.ess < 30
          ? "Too few to trust: choices were mostly fixed lists, so only decisions the other way would have made the same way count. Experiments (radar improve) give them a chance below 1."
          : "Self-normalised inverse-propensity estimate; it counts only what the logged choices could show.",
      ].join("\n"),
    );
  },
});

export const FIT_COMMANDS: Command[] = [
  kinds,
  scoreCmd,
  show,
  report,
  list,
  freezeCmd,
  rescoreCmd,
  abilities,
  priorsCmd,
  refreshCmd,
  compare,
];
