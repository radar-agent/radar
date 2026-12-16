// `radar flow`: the flows (work in steps that follow each other by state), one in full, saving one from JSON, its
// history, its triggers, locking, and starting, following, resuming and stopping runs. Changing and starting them is
// the lead's and the person's, and a locked one only the person's (flows.ts, mayChange).
import { readFileSync } from "node:fs";
import { bool, flag, need, UsageError } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { local } from "../lib/time.ts";
import type { RunRow } from "./data/flow-runs.ts";
import * as runs from "./data/flow-runs.ts";
import * as steps from "./data/flow-steps.ts";
import { resumeRun, runNow, startRun, stopRun } from "./engine.ts";
import {
  ASK_TIMEOUT,
  doesText,
  END,
  endsOf,
  type Flow,
  FlowError,
  gaps,
  getFlow,
  isLocked,
  listFlows,
  parseFlow,
  removeFlow,
  setFlow,
  setLocked,
  versionsOf,
} from "./flows.ts";
import { triggersOf, triggerText } from "./triggers.ts";

const to = (t: string) => (t.startsWith(END) ? `end (${t.slice(END.length)})` : t);

/** A flow as text: its inputs and triggers, each step, what it does, and where each state takes it. */
export function flowText(f: Flow): string {
  const b = f.body;
  const extras = (s: Flow["body"]["steps"][string]) =>
    [
      s.results?.length ? `reports ${s.results.join(" | ")}` : "",
      s.output
        ? `outputs ${Object.entries(s.output)
            .map(([k, v]) => `${k} (${v})`)
            .join(", ")}`
        : "",
      s.timeout || s.ask ? `times out after ${s.timeout ?? ASK_TIMEOUT}` : "",
      s.retry ? `retries on ${s.retry.on.join(" | ")} up to ${s.retry.max}×` : "",
      s.maxVisits ? `at most ${s.maxVisits} visits` : "",
    ].filter(Boolean);
  return [
    `${f.name}: ${b.title}  (v${f.version}, starts at ${b.start}, ends ${endsOf(b).join(" | ")})`,
    ...(b.about ? [b.about] : []),
    ...(Object.keys(b.inputs ?? {}).length
      ? [
          `Inputs: ${Object.entries(b.inputs ?? {})
            .map(([k, v]) => `${k}${v.default !== undefined ? ` (default "${v.default}")` : " (needed)"}${v.about ? `: ${v.about}` : ""}`)
            .join("; ")}`,
        ]
      : []),
    ...(b.triggers ?? []).map(
      (t, i) => `Trigger ${i + 1}: ${t.schedule ? "schedule " : "on "}${triggerText(t)} → "${t.title}" (at most ${t.max ?? 10} a day)`,
    ),
    "",
    ...Object.entries(b.steps).flatMap(([id, s]) => [
      `  ${id}${id === b.start ? " (start)" : ""}: ${doesText(s)}${extras(s).length ? `; ${extras(s).join("; ")}` : ""}`,
      ...Object.entries(s.on).map(([state, t]) => `      ${state.padEnd(18)} → ${to(t)}`),
    ]),
  ].join("\n");
}

/** The endings with no exit, as a warning under a saved flow. */
const gapText = (g: string[]) =>
  g.length
    ? `\n\nEndings with no exit (a run that ends one stops as stuck; add the exit or "otherwise"):\n${g.map((x) => `  ${x}`).join("\n")}`
    : "";

const runLine = (db: Parameters<typeof runNow>[0], r: RunRow) => {
  const now = r.status === "running" ? runNow(db, r) : null;
  const where =
    r.status === "running"
      ? now
        ? `at ${now.step.step}${now.step.ticket ? ` (${now.step.ticket})` : now.step.child ? ` (run ${now.step.child})` : now.step.ask ? ` (ask ${now.step.ask})` : now.branches.length ? ` (${now.branches.map((b) => `${b.branch}: ${b.ticket ?? `run ${b.child}`}`).join(", ")})` : ""}: ${now.states.join(", ") || "waiting"}`
        : "starting"
      : r.status === "ended"
        ? `ended at ${r.exit}`
        : `${r.status}: ${r.why ?? ""}`;
  return `${r.id}  ${r.flow} v${r.version}  ${local(r.started_at)}${r.trigger ? `  (trigger ${r.trigger})` : ""}  ${r.title}\n    ${where}`;
};

export const flowList = defineCommand({
  name: "flow",
  aliases: ["flows"],
  group: "roles",
  flags: ["json"],
  help: "radar flow                                      the flows: work in steps that follow each other by the state each ends in",
  context: { proc: "cli", console: "info" },
  accepts: (pos) => pos.length === 0,
  run: (c, a) => {
    const all = listFlows(c.db);
    if (bool(a, "json")) return out(JSON.stringify(all, null, 2));
    if (!all.length) return out('No flows. Write one as JSON and save it with radar flow set <name> --file <path> --why "…".\n');
    const live = runs.running(c.db);
    return out(
      `${all
        .map(
          (f) =>
            `${f.name}  v${f.version}  ${Object.keys(f.body.steps).length} steps, ends ${endsOf(f.body).join(" | ")}${live.some((r) => r.flow === f.name) ? `  (${live.filter((r) => r.flow === f.name).length} running)` : ""}\n    ${f.body.title}`,
        )
        .join("\n")}\n`,
    );
  },
});

export const flowShow = defineCommand({
  name: "flow show",
  group: "roles",
  flags: ["version", "json"],
  help: "radar flow show <name> [--version n] [--json]   one flow: each step, what it runs, and where each state takes it",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    const v = flag(a, "version");
    const f = getFlow(c.db, name, v ? Number(v.replace(/^v/, "")) : undefined);
    if (!f) throw new FlowError(`no flow ${name}${v ? ` at version ${v}` : ""} (radar flow)`);
    if (bool(a, "json")) return out(`${JSON.stringify(f.body, null, 2)}\n`);
    return out(
      `${flowText(f)}${gapText(gaps(c.db, name, f.body))}\n\nChanged ${local(f.at)} by ${f.by}: ${f.why}${isLocked(c.db, name) ? "\nLocked: only the person changes it." : ""}\n`,
    );
  },
});

export const flowSet = defineCommand({
  name: "flow set",
  group: "roles",
  flags: ["file", "why"],
  help: [
    'radar flow set <name> --file <path|-> --why "…"  save a flow from JSON (a new version): {title, about, start, steps: {id: {ticket|flow|parallel|ask, on}}, inputs?, triggers?}',
    "                                                  radar workflow states lists the states a step may leave by; it warns of endings with no exit",
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    const file = need(flag(a, "file"), "--file <path> (or - for stdin)");
    const f = setFlow(c.db, c.home, c.actor, name, parseFlow(readFileSync(file === "-" ? 0 : file, "utf8")), flag(a, "why") ?? "");
    return out(`${flowText(f)}${gapText(gaps(c.db, name, f.body))}\n`);
  },
});

export const flowRm = defineCommand({
  name: "flow rm",
  aliases: ["flow remove"],
  group: "roles",
  flags: ["why"],
  help: 'radar flow rm <name> --why "…"                  remove a flow (runs under way finish; its versions stay)',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    removeFlow(c.db, c.actor, name, flag(a, "why") ?? "");
    return out(`Removed ${name}. Runs under way finish as they started; radar flow history ${name} has every version.\n`);
  },
});

export const flowHistory = defineCommand({
  name: "flow history",
  group: "roles",
  flags: ["json"],
  help: "radar flow history <name>                       every version of a flow: who changed it, when and why",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    const vs = versionsOf(c.db, name);
    if (bool(a, "json")) return out(JSON.stringify(vs, null, 2));
    if (!vs.length) throw new FlowError(`no flow ${name} has ever been saved`);
    return out(`${vs.map((v) => `v${v.version}  ${local(v.at)}  ${v.by}${v.body ? "" : "  (removed)"}\n    ${v.why}`).join("\n")}\n`);
  },
});

export const flowStart = defineCommand({
  name: "flow start",
  group: "roles",
  flags: ["title", "brief", "repo", "stream", "input"],
  help: 'radar flow start <name> --title "…" [--input k=v]… [--brief "…"] [--repo r] [--stream s]   start a run: its first step\'s work is queued as you',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    const input: Record<string, string> = {};
    for (const kv of a.flags.get("input") ?? []) {
      const i = kv.indexOf("=");
      if (i < 1) throw new UsageError(`--input takes name=value, not ${kv}`);
      input[kv.slice(0, i)] = kv.slice(i + 1);
    }
    const r = startRun(c.db, c.actor, name, {
      title: flag(a, "title") ?? "",
      brief: flag(a, "brief") ?? "",
      repo: flag(a, "repo") ?? null,
      stream: flag(a, "stream") ?? null,
      input,
    });
    return out(`Started ${runLine(c.db, r)}\nradar flow run ${r.id} follows it.\n`);
  },
});

export const flowRuns = defineCommand({
  name: "flow runs",
  group: "roles",
  flags: ["flow", "all", "json"],
  help: "radar flow runs [--flow name] [--all]           runs: where each is and the states that hold for its step (--all: ended ones too)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const flow = flag(a, "flow");
    const list = runs
      .recent(c.db, { ...(flow ? { flow } : {}), limit: 200 })
      .filter((r) => !r.parent && (bool(a, "all") || r.status === "running" || r.status === "stuck"));
    if (bool(a, "json")) return out(JSON.stringify(list, null, 2));
    if (!list.length) return out(`No runs${bool(a, "all") ? "" : " running or stuck (--all for every run)"}.\n`);
    return out(`${list.map((r) => runLine(c.db, r)).join("\n")}\n`);
  },
});

export const flowRun = defineCommand({
  name: "flow run",
  group: "roles",
  flags: ["json"],
  help: "radar flow run <id>                             one run: every step it took, what each ran and the state it left by",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "a run's id (fr-…)");
    const r = runs.get(c.db, id);
    if (!r) throw new UsageError(`no run ${id} (radar flow runs)`);
    const taken = steps.ofRun(c.db, id);
    if (bool(a, "json")) return out(JSON.stringify({ run: r, steps: taken }, null, 2));
    return out(
      `${runLine(c.db, r)}\n${taken
        .map((s) =>
          [
            `  ${local(s.started_at, "time")}  ${s.step}${s.ticket ? ` (${s.ticket})` : s.child ? ` (run ${s.child})` : s.ask ? ` (ask ${s.ask})` : ""}${s.status === "left" ? `  left on ${s.left_on}${s.next ? ` → ${to(s.next)}` : ""}` : "  now"}`,
            ...(s.output ? [`      output ${JSON.stringify(s.output)}`] : []),
            ...steps
              .branchesOf(c.db, s.id)
              .map(
                (b) =>
                  `      ${b.branch}: ${b.ticket ?? `run ${b.child}`}${b.status === "left" ? `  left at ${b.left_on || "–"}` : "  now"}${b.output ? `  output ${JSON.stringify(b.output)}` : ""}`,
              ),
          ].join("\n"),
        )
        .join("\n")}\n`,
    );
  },
});

export const flowStop = defineCommand({
  name: "flow stop",
  group: "roles",
  flags: ["why"],
  help: 'radar flow stop <id> --why "…"                  stop a run and the runs under it (their tickets are left as they are)',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const r = stopRun(c.db, c.actor, need(a.pos[0], "a run's id (fr-…)"), flag(a, "why") ?? "");
    const cur = steps.ofRun(c.db, r.id).at(-1);
    return out(
      `Stopped ${r.id}.${cur?.ticket ? ` Its last ticket, ${cur.ticket}, is left as it is: cancel it if it shouldn't go on.` : ""}\n`,
    );
  },
});

export const flowResume = defineCommand({
  name: "flow resume",
  group: "roles",
  flags: ["at", "latest", "why"],
  help: 'radar flow resume <id> [--at step] [--latest] --why "…"   start a stuck run again at the step it stuck at (or --at), on its flow\'s newest version with --latest',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const at = flag(a, "at");
    const r = resumeRun(c.db, c.actor, need(a.pos[0], "a run's id (fr-…)"), {
      why: flag(a, "why") ?? "",
      latest: bool(a, "latest"),
      ...(at ? { at } : {}),
    });
    return out(`Resumed ${runLine(c.db, r)}\n`);
  },
});

export const flowTriggers = defineCommand({
  name: "flow triggers",
  group: "roles",
  flags: ["json"],
  help: "radar flow triggers                             what starts runs by itself: each flow's schedules and events, when next due, runs today",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const all = listFlows(c.db).flatMap((f) => triggersOf(c.db, f).map((t) => ({ flow: f.name, by: f.by, ...t })));
    if (bool(a, "json")) return out(JSON.stringify(all, null, 2));
    if (!all.length) return out('No triggers. A flow\'s "triggers" start runs on a schedule or an event (radar flow set).\n');
    return out(
      `${all
        .map(
          (t) =>
            `${t.key}  ${t.trigger.schedule ? `schedule ${triggerText(t.trigger)}${t.next ? `, next ${local(t.next)}` : ""}` : `on ${triggerText(t.trigger)}`}
    ${t.today} of ${t.trigger.max ?? 10} runs today; started as ${t.by}`,
        )
        .join("\n")}\n`,
    );
  },
});

export const flowLock = defineCommand({
  name: "flow lock",
  group: "roles",
  help: "radar flow lock <name>                          yours: only you change it from now on (unlock: radar flow unlock <name>)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    setLocked(c.db, c.actor, name, true);
    return out(`Locked ${name}: only you change it now.\n`);
  },
});

export const flowUnlock = defineCommand({
  name: "flow unlock",
  group: "roles",
  help: "radar flow unlock <name>                        Radar may change it again",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a flow's name");
    setLocked(c.db, c.actor, name, false);
    return out(`Unlocked ${name}: Radar may change it again.\n`);
  },
});

export const FLOW_COMMANDS = [
  flowList,
  flowShow,
  flowSet,
  flowRm,
  flowHistory,
  flowStart,
  flowRuns,
  flowRun,
  flowResume,
  flowStop,
  flowTriggers,
  flowLock,
  flowUnlock,
];
