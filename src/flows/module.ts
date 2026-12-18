// Flows: workflows written in the workflow language (docs/plans/workflow-language.md): graphs of typed nodes, each
// saved version checked whole and kept. This module adds the core's node types (nodes/) to the catalog the language
// reads (src/nodes/types.ts NODE_TYPES), runs workflows (run.ts) and their triggers (triggers.ts) each conductor
// pass, keeps their versions (store.ts) and numbers (numbers.ts), and gives `radar flow` and the Flow page. Without it
// no workflow runs, the catalog has only what other modules add, tickets work as they always do, and its tables stay,
// unread.

import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { argsProblem, argvOf, judgeTooled, tooledNamed } from "../cli/tooled.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { HOOK_ROUTES } from "../forge/hooks.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { EVENT_TYPES } from "../nodes/events.ts";
import { NODE_TYPES } from "../nodes/types.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { streamAutonomy } from "../tasks/autonomy.ts";
import { LOOP_DECISIONS } from "../tasks/loop.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { FLOW_COMMANDS } from "./cli.ts";
import { FLOWS_MIGRATIONS } from "./data/schema.ts";
import { RADAR_EVENT_TYPES } from "./event-types.ts";
import { syncInbox } from "./events.ts";
import { guardLive } from "./guard.ts";
import { FLOWS_INVARIANTS } from "./invariants.ts";
import { convertLegacy } from "./legacy.ts";
import { useCommandKit } from "./nodes/command.ts";
import { DEVELOPMENT_NODE_TYPES } from "./nodes/development.ts";
import { CORE_NODE_TYPES } from "./nodes/index.ts";
import { advanceAll, forgetSensitive } from "./run.ts";
import { shadowDecision, shipDevelopment } from "./shadow.ts";
import { isLocked, listWorkflows, PARAMS_LEVEL, STRUCTURE_LEVEL } from "./store.ts";
import { guardTries } from "./tries.ts";
import { fireTriggers } from "./triggers.ts";
import { FLOW_ROUTES } from "./web.ts";
import { FLOW_HOOK_ROUTE } from "./webhooks.ts";

const HOUR = 3_600_000;
let converted = false;
let forgotAt = 0;

export default {
  id: "flows",
  doc: "workflows: graphs of typed nodes (an agent's ticket, a script, a question, a choice, a loop, another workflow), every version kept and checked",
  register() {
    // core/command runs Radar's own tooled commands: the CLI's catalog and judge, handed to it here.
    const of = (name: string) => {
      const c = tooledNamed(name);
      if (!c) throw new Error(`no command ${name}`);
      return c;
    };
    useCommandKit({
      tooledNamed,
      argsProblem: (name, args, o) => argsProblem(of(name), args, o),
      judgeTooled,
      argvOf: (name, args) => argvOf(of(name), args),
    });
    MODULE_SCHEMA.add(FLOWS_MIGRATIONS, new URL("./data/migrations/", import.meta.url));
    NODE_TYPES.add(...CORE_NODE_TYPES, ...DEVELOPMENT_NODE_TYPES);
    LOOP_DECISIONS.add(shadowDecision);
    EVENT_TYPES.add(...RADAR_EVENT_TYPES);
    MODULE_COMMANDS.add(...FLOW_COMMANDS);
    UI_ROUTES.add(...FLOW_ROUTES);
    HOOK_ROUTES.add(FLOW_HOOK_ROUTE);
    INVARIANT_RULES.add(...FLOWS_INVARIANTS);
    CAPABILITIES.add({
      id: "flows",
      area: "Improving itself",
      title: "Change the workflows you design, and make a change live",
      means:
        "Radar changes a workflow's settings (limits, timeouts, an agent step's role) when General's ceiling is at 3, and its shape too (its steps, what starts each, how it ends) at 4. Below that it saves a draft and asks you to make it live. Every change is a version you can put back, and a change it tries on a share of runs rolls back by itself if it does worse. A workflow you lock only you change.",
      control: `General's ceiling: ${PARAMS_LEVEL} for settings, ${STRUCTURE_LEVEL} for shape; radar flow lock|unlock <name>. Yours`,
      events: ["flow_locked", "flow_unlocked", "autonomy_set"],
      state: (c) => {
        const max = streamAutonomy(c.db, c.cfg, null).max;
        const all = listWorkflows(c.db);
        const locked = all.filter((w) => isLocked(c.db, w.name)).length;
        const count = `${all.length} workflow${all.length === 1 ? "" : "s"}${locked ? `, ${locked} locked` : ""}`;
        if (max >= STRUCTURE_LEVEL) return { on: true, now: `${count}; settings and shape, at General's ceiling ${max}` };
        if (max >= PARAMS_LEVEL)
          return {
            on: true,
            now: `${count}; settings only, shape as a draft for the person, at General's ceiling ${max}`,
            next: `the person raises General's ceiling to ${STRUCTURE_LEVEL}: radar stream set general --autonomy-max ${STRUCTURE_LEVEL}`,
          };
        return {
          on: false,
          now: `${count}; drafts only, at General's ceiling ${max}`,
          next: `the person raises General's ceiling to ${PARAMS_LEVEL}: radar stream set general --autonomy-max ${PARAMS_LEVEL}`,
        };
      },
    });
    CONDUCTOR_JOBS.add({
      name: "flows",
      run: (c) => {
        const ctx = { db: c.db, home: c.home, wc: c };
        if (!converted) {
          convertLegacy(c.db, c.home);
          shipDevelopment(c.db, c.home);
          converted = true;
        }
        syncInbox(c.db);
        fireTriggers(ctx);
        advanceAll(ctx);
        if (nowMs() - forgotAt > HOUR) {
          forgetSensitive(c.db);
          guardLive(ctx);
          guardTries(ctx);
          forgotAt = nowMs();
        }
      },
    });
    NEWS.add(
      {
        kind: "flow_stuck",
        text: (p) =>
          `The ${String(p.flow)} workflow's run ${String(p.run)} (${first(String(p.title ?? ""), 80)}) is stuck${p.node ? ` at ${String(p.node)}` : ""}: ${first(String(p.why ?? ""), 240)}. radar flow run ${String(p.run)}; fix what's wrong (radar flow edit) and radar flow resume it, or tell the person`,
      },
      {
        kind: "flow_ended",
        text: (p) =>
          p.parent
            ? null
            : `The ${String(p.flow)} workflow's run ${String(p.run)} (${first(String(p.title ?? ""), 80)}) ended at ${String(p.exit)}.`,
      },
      {
        kind: "flow_guardrail_broken",
        text: (p) =>
          `The ${String(p.flow)} workflow's v${String(p.version)} broke a guardrail v${String(p.parent)} kept, over ${String(p.runs)} runs: ${(p.guardrails as string[]).join("; ")}. ${p.rolled_back ? `Radar put v${String(p.parent)} back live. radar flow history ${String(p.flow)}; try the change another way` : `It's the person's version (or locked), so it stays live: tell them what broke`}.`,
      },
      {
        kind: "flow_try_guardrail",
        text: (p) =>
          `The ${String(p.flow)} workflow's tried v${String(p.version)} broke ${(p.guardrails as string[]).join(", ")}, which v${String(p.against)} kept, over ${String(p.runs)} runs. ${p.stopped ? "Radar stopped the try: new runs take the live version. radar flow history; try the change another way" : `It's the person's try (or the workflow is locked), so it goes on: tell them (radar flow try ${String(p.flow)})`}.`,
      },
      {
        kind: "flow_try_started",
        text: (p, e) =>
          isPerson(e.actor)
            ? `The person is trying the ${String(p.flow)} workflow's v${String(p.version)} on ${String(p.share)}% of new runs beside v${String(p.against)}: ${first(String(p.why ?? ""), 200)}. radar flow try ${String(p.flow)}`
            : null,
      },
      {
        kind: "flow_trigger_limited",
        text: (p) =>
          `The ${String(p.flow)} workflow's trigger ${String(p.trigger)} reached its most runs today (${String(p.max)}) and waits until tomorrow. If that's a loop, change the trigger: radar flow show ${String(p.flow)}`,
      },
      {
        kind: "flow_changed",
        text: (p, e) =>
          isPerson(e.actor)
            ? `The person changed the ${String(p.name)} workflow (v${String(p.version)}${p.live ? "" : ", a draft"}): ${first(String(p.why ?? ""), 200)}. radar flow show ${String(p.name)}`
            : null,
      },
      {
        kind: "flow_converted",
        text: (p) =>
          `The ${String(p.name)} flow is a workflow now (v1, live)${Array.isArray(p.notes) && p.notes.length ? `; not carried over: ${first(p.notes.join("; "), 300)}` : ""}. radar flow show ${String(p.name)}`,
      },
      {
        kind: "flow_convert_failed",
        text: (p) =>
          `The ${String(p.name)} flow couldn't become a workflow: ${first(String(p.why ?? ""), 300)}. Rewrite it in the workflow language (radar flow guide; a step that loops back is a core/loop now) and save it with radar flow set ${String(p.name)}.`,
      },
      {
        kind: "flow_legacy_stopped",
        text: (p) =>
          `A run of the ${String(p.flow)} flow (${first(String(p.title ?? ""), 80)}) was stopped: flows became workflows. Start it again with radar flow start ${String(p.flow)} if it should go on.`,
      },
    );
    GLANCE.add(
      '- *Workflows*: `radar flow` (graphs of typed nodes: an agent\'s ticket, a script, a question for the person, a switch, a wait, a loop, a group, another workflow, triggers on a schedule or an event; `radar flow guide` explains the language, `radar flow types` and `radar flow type <type>` the nodes, `radar flow starters` workflows to begin from: save one with `radar flow set <name> --from <starter> --why "…"`), `radar flow show <name>` (in run order, with each node\'s numbers), `radar flow numbers <name>` (with each edge taken), `radar flow why <run>` (where a run went wrong, most certain first), `radar flow dry-run <name> [--replay <run>] [--assume node=outcome]` (the path a version takes, nothing filed or sent), `radar flow events` (what a trigger or wait can name), `radar flow shadow` (the development loop\'s decisions beside what the development workflow\'s params would choose), `radar flow runs`, `radar flow run <id>`. Change one by operations with `radar flow edit <name> --ops \'<json>\' --why "…" --hypothesis "…"` or save a whole document with `radar flow set <name> --file <path> --why "…"` (checked whole before it saves; `--removes a,b` to drop nodes on purpose; `--draft` to save without making it live; `radar flow promote|rollback|restore`; `radar flow try <name> --version <n> --share 20 --why "…"` sends a share of new runs to a candidate beside the live one, and `radar flow try <name>` compares them once each side has 5 finished runs: promote the winner, or `--stop`). You change params and roles at autonomy 3 and the structure at 4 (General\'s ceiling, which the person sets, not its level); below that, save it with `--draft` and ask the person to promote it. Start one with `radar flow start <name> --title "…" [--input k=v]…` (its work is filed as you), resume a stuck one with `radar flow resume <id> [--at node] [--latest] --why "…"`, stop one with `radar flow stop <id> --why "…"`. A stuck run is news to you, and so is a version you made that broke a guardrail (Radar puts its parent back) or a candidate you tried that broke one (Radar stops the try). A locked workflow is the person\'s.',
    );
    // Locking a workflow decides what the lead may change, so it's the person's; setLocked refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+flows?(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(lock|unlock)\b/,
      reason: "locking or unlocking a workflow is the person's. Tell them what you'd lock or unlock, and why",
    });
    // A webhook's secret is a credential, so setting one is the person's; setWebhook refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+flows?(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+webhook\b/,
      reason:
        "a workflow's webhook takes a secret, so setting it up is the person's. Tell them which workflow and node, and what will send to it",
    });
  },
} satisfies Module;
