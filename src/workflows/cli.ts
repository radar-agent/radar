// `radar workflow`: the workflows (which role runs each stage, for a stream or a repo), one in full, changing one, its
// history and putting a version back, and which role each stage runs for some work now. Changing them is the lead's
// and the person's (workflows.ts, mayChange); locking one is the person's.
import { bool, flag, flags, need, needInt, sinceFlag, UsageError } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { local } from "../lib/time.ts";
import { allWorkTypes, stageStates, statesOf } from "../prs/work-types.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { allStages, ENDS, stageDef, stageWork } from "../tasks/stages.ts";
import { GENERAL } from "../tasks/streams.ts";
import { getTicket } from "../tasks/tickets.ts";
import { numbersLine, stageNumbers } from "./numbers.ts";
import { repeats } from "./repeats.ts";
import {
  getWorkflow,
  listWorkflows,
  type Rule,
  removeWorkflow,
  restoreWorkflow,
  ruleText,
  setLocked,
  setWorkflow,
  versionsOf,
  type When,
  type Workflow,
  WorkflowError,
  type WorkflowInput,
} from "./workflows.ts";

const scope = (w: Workflow) =>
  [w.streams.length ? `streams ${w.streams.join(", ")}` : "", w.repos.length ? `repos ${w.repos.join(", ")}` : ""]
    .filter(Boolean)
    .join(" in ") || "all work";

const summary = (w: Workflow) =>
  `${w.name}  v${w.version}  ${scope(w)}${w.off ? "  (off)" : ""}${w.locked ? "  (locked)" : ""}\n    ${
    Object.entries(w.stages)
      .map(([s, rules]) => `${s}: ${rules.map(ruleText).join(", else ")}`)
      .join("; ") || "no stages bound yet"
  }${w.loop?.mode || w.loop?.development ? `\n    the development loop: ${[w.loop.mode ? `run by ${w.loop.mode === "graph" ? "the graph" : w.loop.mode === "shadow" ? "the code, in shadow" : "the code"}` : "", w.loop.development ? `on the ${w.loop.development} workflow` : ""].filter(Boolean).join(", ")} (new tickets)` : ""}`;

/** One `--stage` value: `<stage>=<role>`, optionally `when state=<a,b> checks=<regex> labels=<a,b> title=<regex>`. */
export function parseStage(v: string): { stage: string; rule: Rule } {
  const m = /^\s*([a-z0-9-]+)\s*=\s*([A-Za-z0-9._-]+)\s*(?:when\s+(.+))?$/.exec(v);
  if (!m) throw new UsageError(`--stage is <stage>=<role> [when state=<a,b> checks=<regex> labels=<a,b> title=<regex>], not "${v}"`);
  const [, stage, role, cond] = m as unknown as [string, string, string, string | undefined];
  if (!cond) return { stage, rule: { role } };
  const when: When = {};
  for (const part of cond.match(/(\w+)=("[^"]*"|\S+)/g) ?? []) {
    const i = part.indexOf("=");
    const k = part.slice(0, i);
    const val = part.slice(i + 1).replace(/^"|"$/g, "");
    if (k === "checks") when.checks = val;
    else if (k === "title") when.title = val;
    else if (k === "labels" || k === "state")
      when[k] = val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else throw new UsageError(`a rule's condition is state=, checks=, labels= or title=, not ${k}=`);
  }
  if (!Object.keys(when).length)
    throw new UsageError(`"when" needs a condition: state=<a,b>, checks=<regex>, labels=<a,b> or title=<regex>`);
  return { stage, rule: { role, when } };
}

const listOf = (v: string | undefined) =>
  v === undefined
    ? undefined
    : v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

export const workflowList = defineCommand({
  name: "workflow",
  aliases: ["workflows"],
  group: "roles",
  flags: ["json"],
  help: "radar workflow                                  the workflows: which role runs each stage, for which streams and repos",
  context: { proc: "cli", console: "info" },
  accepts: (pos) => pos.length === 0,
  run: (c, a) => {
    const all = listWorkflows(c.db);
    if (bool(a, "json")) return out(JSON.stringify(all, null, 2));
    if (!all.length)
      return out(
        'No workflows: every stage runs its own role (radar workflow which shows them). Make one with radar workflow set <name> --stage <stage>=<role> --why "…"\n',
      );
    return out(`${all.map(summary).join("\n")}\n`);
  },
});

export const workflowShow = defineCommand({
  name: "workflow show",
  group: "roles",
  flags: ["json"],
  help: "radar workflow show <name>                      one workflow: what it's for, and each stage's rules in order",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const w = getWorkflow(c.db, name);
    if (!w) throw new WorkflowError(`no workflow ${name} (radar workflow list)`);
    if (bool(a, "json")) return out(JSON.stringify(w, null, 2));
    const lines = [
      `${w.name}: ${w.title}  (v${w.version}, ${scope(w)}${w.off ? ", off" : ""}${w.locked ? ", locked: only the person changes it" : ""})`,
      ...(w.about ? [w.about] : []),
      "",
      ...allStages().map((s) => {
        const rules = w.stages[s.id];
        return `  ${s.id.padEnd(12)} ${rules ? rules.map(ruleText).join(", else ") : `(not set: ${s.role}, or a less specific workflow's)`}`;
      }),
      "",
      `Changed ${local(w.updated_at)} by ${w.updated_by}. radar workflow history ${w.name} lists every version.`,
    ];
    return out(`${lines.join("\n")}\n`);
  },
});

/** `--loop` and `--development` as a change to the workflow's loop switch: `default` unsets a field. */
function loopInput(mode: string | undefined, development: string | undefined): Pick<WorkflowInput, "loop"> {
  if (mode === undefined && development === undefined) return {};
  if (mode !== undefined && !["graph", "shadow", "code", "default"].includes(mode))
    throw new UsageError(`--loop is graph, shadow, code or default, not "${mode}"`);
  return {
    loop: {
      ...(mode !== undefined ? { mode: mode === "default" ? null : (mode as "graph" | "shadow" | "code") } : {}),
      ...(development !== undefined ? { development: development === "default" ? null : development } : {}),
    },
  };
}

export const workflowSet = defineCommand({
  name: "workflow set",
  group: "roles",
  flags: ["stage", "clear", "streams", "repos", "title", "about", "off", "on", "loop", "development", "why"],
  help: [
    'radar workflow set <name> --stage <stage>=<role> [when state=<a,b> checks=<re> labels=<a,b> title=<re>]… [--clear <stage>] [--streams a,b] [--repos x] [--title …] [--about …] [--off|--on] [--loop graph|shadow|code|default] [--development <flow>|default] --why "…"',
    "                                                  create or change a workflow (a new version); --stage again for the same",
    "                                                  stage adds a rule after it, tried in order; the first that matches runs",
    "                                                  --loop: who runs new tickets' development loop (graph: the development",
    "                                                  workflow; code; shadow: code, compared with it); --development: which flow",
  ],
  context: { proc: "cli", console: "info" },
  tool: {
    doc: 'Create or change a workflow: which role runs each stage of the work for some streams or repos. Each stage value is "<stage>=<role>", optionally followed by " when state=<a,b> checks=<regex> labels=<a,b> title=<regex>" (state: a state the work is in now, as radar workflow states <stage> lists them); give the same stage more than once for rules tried in order (an unconditional one last). Stages: radar workflow which. Say why.',
    params: {
      type: "object",
      properties: {
        name: { type: "string", description: "the workflow's name: lowercase words and dashes" },
        stage: { type: "array", items: { type: "string" }, description: '"<stage>=<role> [when …]", in order' },
        clear: { type: "array", items: { type: "string" }, description: "stages to stop binding" },
        streams: { type: "string", description: "comma-separated streams it's for (general for General); empty: any" },
        repos: { type: "string", description: "comma-separated repos it's for; empty: any" },
        title: { type: "string" },
        about: { type: "string" },
        loop: {
          type: "string",
          enum: ["graph", "shadow", "code", "default"],
          description:
            "who runs new tickets' development loop for its streams and repos: graph (its development workflow), shadow (the code, compared with it), code; default unsets it",
        },
        development: { type: "string", description: "the development workflow (a flow) its tickets run; default unsets it" },
        why: { type: "string", description: "why this change: its history keeps it" },
      },
      required: ["name", "why"],
    } as never,
    pos: ["name"],
  },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    if (bool(a, "off") && bool(a, "on")) throw new UsageError("--off or --on, not both");
    const stages: Record<string, Rule[]> = {};
    for (const v of a.flags.get("stage") ?? []) {
      const { stage, rule } = parseStage(v);
      stages[stage] = [...(stages[stage] ?? []), rule];
    }
    const input: WorkflowInput = {
      ...(Object.keys(stages).length ? { stages } : {}),
      ...(a.flags.has("clear") ? { clear: flags(a, "clear") } : {}),
      ...(a.flags.has("streams") ? { streams: listOf(flag(a, "streams")) } : {}),
      ...(a.flags.has("repos") ? { repos: listOf(flag(a, "repos")) } : {}),
      ...(flag(a, "title") !== undefined ? { title: flag(a, "title") } : {}),
      ...(flag(a, "about") !== undefined ? { about: flag(a, "about") } : {}),
      ...(bool(a, "off") ? { off: true } : bool(a, "on") ? { off: false } : {}),
      ...loopInput(flag(a, "loop"), flag(a, "development")),
    };
    const was = getWorkflow(c.db, name);
    const w = setWorkflow(c.db, c.home, c.actor, name, input, flag(a, "why") ?? "");
    const dropped = Object.keys(was?.stages ?? {}).filter((s) => !w.stages[s]);
    return out(
      `${summary(w)}\n${dropped.length ? `    no longer binds ${dropped.join(", ")} (radar workflow restore ${name} ${was?.version} puts them back)\n` : ""}`,
    );
  },
});

export const workflowRm = defineCommand({
  name: "workflow rm",
  aliases: ["workflow remove"],
  group: "roles",
  flags: ["why"],
  help: 'radar workflow rm <name> --why "…"              remove a workflow (its versions stay: radar workflow restore brings it back)',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const w = removeWorkflow(c.db, c.actor, need(a.pos[0], "a workflow's name"), flag(a, "why") ?? "");
    return out(`Removed ${w.name} (v${w.version}); its stages go to what else applies.\n`);
  },
});

export const workflowHistory = defineCommand({
  name: "workflow history",
  group: "roles",
  flags: ["json"],
  help: "radar workflow history <name>                   every version of a workflow: who changed it, when and why",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const vs = versionsOf(c.db, name);
    if (bool(a, "json")) return out(JSON.stringify(vs, null, 2));
    if (!vs.length) throw new WorkflowError(`no workflow ${name} has ever been saved`);
    return out(`${vs.map((v) => `v${v.version}  ${local(v.at)}  ${v.by}\n    ${v.why}`).join("\n")}\n`);
  },
});

export const workflowRestore = defineCommand({
  name: "workflow restore",
  group: "roles",
  flags: ["why"],
  help: 'radar workflow restore <name> <version> --why "…"  put a workflow back as it was at a version (as a new version)',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const version = needInt(a.pos[1]?.replace(/^v/, ""), "the version to restore");
    const w = restoreWorkflow(c.db, c.home, c.actor, name, version, flag(a, "why") ?? "");
    return out(`${summary(w)}\n`);
  },
});

const lockCommand = (lock: boolean) =>
  defineCommand({
    name: lock ? "workflow lock" : "workflow unlock",
    group: "roles",
    help: lock ? "radar workflow lock|unlock <name>               yours: a locked workflow only you change" : undefined,
    context: { proc: "cli", console: "info" },
    run: (c, a) => {
      const w = setLocked(c.db, c.actor, need(a.pos[0], "a workflow's name"), lock);
      return out(`${w.name} is ${lock ? "locked: only you change it" : "unlocked: the lead may change it too"}.\n`);
    },
  });
export const workflowLock = lockCommand(true);
export const workflowUnlock = lockCommand(false);

export const workflowWhich = defineCommand({
  name: "workflow which",
  group: "roles",
  flags: ["stream", "repo", "ticket", "json"],
  help: "radar workflow which [--stream s] [--repo r] [--ticket id]  which role runs each stage for that work now, and why",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = flag(a, "ticket");
    const ticket = id ? getTicket(c.db, id) : null;
    if (id && !ticket) throw new UsageError(`no ticket ${id}`);
    const stream = flag(a, "stream");
    const repo = flag(a, "repo") ?? ticket?.repo ?? null;
    const rows = allStages().map((s) => {
      const r = chooseRole(c, {
        stage: s.id,
        ticket,
        repo,
        ...(stream !== undefined ? { stream: stream === GENERAL ? null : stream } : {}),
      });
      return { stage: s.id, title: s.title, role: r.role, why: r.why, workflow: r.workflow, skipped: r.skipped, next: s.next };
    });
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    const end = (to: string) => ENDS[to as keyof typeof ENDS] ?? to;
    return out(
      `${rows
        .map(
          (r) =>
            `  ${r.stage.padEnd(12)} ${r.role.padEnd(16)} ${r.why}${r.skipped.length ? `\n${" ".repeat(16)}passed over: ${r.skipped.join("; ")}` : ""}\n${" ".repeat(16)}→ ${r.next.map((n) => `${end(n.to)} (${n.when})`).join(", ")}`,
        )
        .join("\n")}\n`,
    );
  },
});

export const workflowStates = defineCommand({
  name: "workflow states",
  group: "roles",
  flags: ["ticket", "json"],
  help: "radar workflow states [<stage>] [--ticket id]       the states a rule may test (a stage's work's, or every kind of work's), and which hold for a ticket now",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const stage = a.pos[0];
    if (stage && !stageDef(stage)) throw new UsageError(`no stage ${stage} (radar workflow which lists them)`);
    const id = flag(a, "ticket");
    if (id && !getTicket(c.db, id)) throw new UsageError(`no ticket ${id}`);
    const kinds = allWorkTypes().filter((w) => !stage || stageWork(stage).includes(w.id));
    const now = id ? statesOf(c.db, id) : null;
    if (bool(a, "json")) return out(JSON.stringify({ stage: stage ?? null, work: kinds.map(({ read, ...w }) => w), now }, null, 2));
    const lines = kinds.flatMap((w) => [
      `${w.title} (${w.id}): ${w.about}`,
      ...w.states.map((s) => `  ${now?.includes(s.id) ? "●" : " "} ${s.id.padEnd(18)} ${s.about}${s.ends ? " (the work is over)" : ""}`),
    ]);
    const head = stage
      ? `What ${stage}'s work can be in (${stageStates(stage).length} states): a rule tests them with when state=<a,b>.`
      : "";
    return out(`${[head, ...lines, now ? `\n● holds for ${id} now: ${now.join(", ") || "none"}` : ""].filter(Boolean).join("\n")}\n`);
  },
});

export const workflowNumbers = defineCommand({
  name: "workflow numbers",
  group: "roles",
  flags: ["since", "workflow", "json"],
  help: "radar workflow numbers [--since 30d] [--workflow name]  what each stage did, per role and workflow, and what a ticket cost after it",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const since = sinceFlag(flag(a, "since") ?? "30d");
    const wf = flag(a, "workflow");
    const rows = stageNumbers(c.db, since, wf ? { workflow: wf } : {});
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    if (!rows.length) return out("No runs in that window.\n");
    return out(
      `${rows.map((n) => `  ${n.stage.padEnd(12)} ${n.role.padEnd(16)} ${n.workflow ?? "(no workflow)"}\n${" ".repeat(16)}${numbersLine(n)}`).join("\n")}\n`,
    );
  },
});

export const workflowRepeats = defineCommand({
  name: "workflow repeats",
  group: "roles",
  flags: ["stage", "since", "min", "json"],
  help: "radar workflow repeats [--stage s] [--since 30d] [--min 3]   runs of a stage that keep running the same commands: jobs for a script role",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const since = sinceFlag(flag(a, "since") ?? "30d");
    const min = Number(flag(a, "min") ?? 3);
    if (!Number.isInteger(min) || min < 2) throw new UsageError("--min is a whole number, 2 or more");
    const stage = flag(a, "stage");
    const found = repeats(c.db, since, { min, ...(stage ? { stage } : {}) });
    if (bool(a, "json")) return out(JSON.stringify(found, null, 2));
    if (!found.length) return out("No stage's runs repeated the same commands in that window.\n");
    return out(
      `${found
        .map((r) => {
          const name = `${r.stage}-script`;
          const script = r.commands.join("\n").replace(/'/g, "'\\''");
          return [
            `${r.stage}: ${r.runs} runs on ${r.tickets} tickets ran only these commands and changed nothing by hand (${r.roles.join(", ")}; ${Math.round(r.fresh / 1000)}k tokens a run):`,
            ...r.commands.map((x) => `    ${x}`),
            r.cut ? "  A command was cut where it was recorded: check it before you use it." : "",
            `  Quoted text is "…": fill it in. As a script role, run first by a workflow rule with an agent's rule after it:`,
            `    radar role new ${name} --description "…" --script '${script}'`,
          ]
            .filter(Boolean)
            .join("\n");
        })
        .join("\n\n")}\n`,
    );
  },
});

export const WORKFLOW_COMMANDS = [
  workflowNumbers,
  workflowRepeats,
  workflowList,
  workflowShow,
  workflowSet,
  workflowRm,
  workflowHistory,
  workflowRestore,
  workflowLock,
  workflowUnlock,
  workflowWhich,
  workflowStates,
];
