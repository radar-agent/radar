// Flows: workflows written in the workflow language (docs/plans/workflow-language.md): graphs of typed nodes, each
// saved version checked whole and kept. This module adds the core's node types (nodes/) to the catalog the language
// reads (src/nodes/types.ts NODE_TYPES), runs workflows (run.ts) and their triggers (triggers.ts) each conductor
// pass, keeps their versions (store.ts) and numbers (numbers.ts), and gives `radar flow` and the Flow page. Without it
// no workflow runs, the catalog has only what other modules add, tickets work as they always do, and its tables stay,
// unread.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { argsProblem, argvOf, judgeTooled, tooledNamed } from "../cli/tooled.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { checksStep, deliverStep, landPassed, reviewStep } from "../conductor/steps.ts";
import { GLANCE } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { FIND_SOURCES } from "../context/find.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { HOOK_ROUTES } from "../forge/hooks.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import { DEFAULT_DIRS } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { EVENT_TYPES } from "../nodes/events.ts";
import { NODE_TYPES, nodeTypes, readNodeSources } from "../nodes/types.ts";
import { DOCTOR_CHECKS } from "../onboarding/doctor.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { streamAutonomy } from "../tasks/autonomy.ts";
import { LOOP_DECISIONS, LOOP_RUNNERS } from "../tasks/loop.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { FLOW_COMMANDS } from "./cli.ts";
import { FLOWS_MIGRATIONS } from "./data/schema.ts";
import { offeredRevision, recordDecision, shipDevelopment } from "./decisions.ts";
import { RADAR_EVENT_TYPES } from "./event-types.ts";
import { syncInbox } from "./events.ts";
import { guardLive } from "./guard.ts";
import { FLOWS_INVARIANTS } from "./invariants.ts";
import { convertLegacy } from "./legacy.ts";
import { isLoopRun, loopRunner } from "./loop.ts";
import { useCommandKit } from "./nodes/command.ts";
import { DEVELOPMENT_NODE_TYPES, useLoopKit } from "./nodes/development.ts";
import { CORE_NODE_TYPES } from "./nodes/index.ts";
import { advanceAll, forgetSensitive } from "./run.ts";
import { STARTERS } from "./starters.ts";
import { isLocked, listWorkflows, PARAMS_LEVEL, STRUCTURE_LEVEL } from "./store.ts";
import { guardTries } from "./tries.ts";
import { fireTriggers } from "./triggers.ts";
import { FLOW_ROUTES } from "./web.ts";
import { FLOW_HOOK_ROUTE } from "./webhooks.ts";

const HOUR = 3_600_000;

/** A saved version's changes for the lead's news: the first dozen lines. */
const changesText = (v: unknown): string => {
  const lines = Array.isArray(v) ? (v as string[]) : [];
  if (!lines.length) return "";
  return ` What changed:\n${lines
    .slice(0, 12)
    .map((l) => `  ${l}`)
    .join("\n")}${lines.length > 12 ? `\n  …and ${lines.length - 12} more (radar flow history)` : ""}\n`;
};
let converted = false;
let forgotAt = 0;

export default {
  id: "flows",
  doc: "workflows: graphs of typed nodes (an agent's ticket, a script, a question, a choice, a loop, another workflow), every version kept and checked",
  register() {
    // Its skill for the lead (defaults/skills/), which goes when the module does.
    DEFAULT_DIRS.add(join(dirname(fileURLToPath(import.meta.url)), "defaults"));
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
    LOOP_DECISIONS.add(recordDecision);
    // The development loop runs as a workflow: its nodes act through the conductor's own steps, handed to them here.
    useLoopKit({
      checks: checksStep,
      review: reviewStep,
      deliver: (c, p, limits) => deliverStep(c, p, limits),
      land: (c, id, repo, from, graph) => landPassed(c, id, repo, from, graph),
    });
    LOOP_RUNNERS.add(loopRunner());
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
        // A ticket's development run moves on the loop's pass in the conductor's tick, minding its hand-backs.
        advanceAll(ctx, { skip: (run) => isLoopRun(c.db, run) });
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
            ? `The person changed the ${String(p.name)} workflow (v${String(p.version)}${p.live ? "" : ", a draft"}): ${first(String(p.why ?? ""), 200)}.${changesText(p.changes)} radar flow show ${String(p.name)}`
            : e.actor === "radar" && p.live
              ? `Radar's new shipped ${String(p.name)} workflow is live as v${String(p.version)}: ${first(String(p.why ?? ""), 200)}.${changesText(p.changes)} radar flow show ${String(p.name)}`
              : null,
      },
      {
        kind: "flow_revision_offered",
        text: (p) =>
          `Radar ships revision ${String(p.revision)} of the ${String(p.name)} workflow, but the live v${String(p.live)} is your own, so it's saved as a draft, v${String(p.version)}, with v${String(p.live)}'s params carried over. v${String(p.live)} stays live until you promote it.${changesText(p.changes)} Check that every setting you rely on is still there (radar flow show ${String(p.name)} --version ${String(p.version)}), fix what isn't on the draft (radar flow edit ${String(p.name)} --base ${String(p.version)} --draft), then promote it (radar flow promote ${String(p.name)} <version> --why "…") or tell the person why not.`,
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
    DOCTOR_CHECKS.add((c) => {
      const o = offeredRevision(c.db);
      return o
        ? [
            {
              bad: true,
              what: `Radar's shipped revision ${o.revision} of the development workflow waits as a draft (v${o.version}): v${o.live}, someone's own, is live`,
              fix: `read it (radar flow show development --version ${o.version}), then radar flow promote development ${o.version} --why "…", or keep v${o.live}`,
            },
          ]
        : [];
    });
    // `radar find` reaches the node types (a plugin's included) and the starter workflows by what they're for.
    FIND_SOURCES.add(({ home }) => {
      readNodeSources(home);
      // nodeTypes() lists each type's newest version first.
      const latest = new Map<string, ReturnType<typeof nodeTypes>[number]>();
      for (const t of nodeTypes()) if (!latest.has(t.id)) latest.set(t.id, t);
      return [
        ...[...latest.values()].map((t) => ({
          kind: "node type",
          name: t.id,
          what: `${t.title}: ${t.summary} ${t.use} ${(t.keywords ?? []).join(" ")}`,
          use: `radar flow type ${t.id}`,
        })),
        ...STARTERS.map((s) => ({
          kind: "starter workflow",
          name: s.id,
          what: `${s.title}. ${s.about}`,
          use: `radar flow starters ${s.id}`,
        })),
      ];
    });
    GLANCE.add(
      '- *Workflows* (`flows`): `radar flow` (graphs of typed nodes), `radar flow guide|types|starters`, `radar flow show|numbers|why|dry-run <name>`, `radar flow edit|set|try <name> --why "…"`, `radar flow start|resume|stop`.',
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
