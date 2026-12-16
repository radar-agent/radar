// Flows: work in steps that follow each other by state (flows.ts): each step a ticket, another flow (nested as deep as
// they're written), branches run at once, or a question for the person. The conductor starts the runs triggers call for
// (triggers.ts) and moves every run on each pass (engine.ts); `radar flow` saves, starts, follows, resumes and stops
// them, and the Flow page shows, starts and edits them. Without this module nothing runs in flows, tickets work as they
// always do, and its tables stay, unread.

import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import type { Module } from "../lib/modules.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { FLOW_COMMANDS } from "./cli.ts";
import { FLOWS_MIGRATIONS } from "./data/schema.ts";
import { advanceFlows } from "./engine.ts";
import { FLOWS_INVARIANTS } from "./invariants.ts";
import { fireTriggers } from "./triggers.ts";
import { FLOW_ROUTES } from "./web.ts";

export default {
  id: "flows",
  doc: "work in steps that follow each other by state: each step a ticket or another flow, every version kept",
  register() {
    MODULE_SCHEMA.add(FLOWS_MIGRATIONS, new URL("./data/migrations/", import.meta.url));
    MODULE_COMMANDS.add(...FLOW_COMMANDS);
    UI_ROUTES.add(...FLOW_ROUTES);
    INVARIANT_RULES.add(...FLOWS_INVARIANTS);
    CONDUCTOR_JOBS.add({
      name: "flows",
      run: (c) => {
        fireTriggers(c.db);
        advanceFlows(c.db, c);
      },
    });
    NEWS.add(
      {
        kind: "flow_stuck",
        text: (p) =>
          `The ${String(p.flow)} flow's run ${String(p.run)} (${first(String(p.title ?? ""), 80)}) is stuck: ${first(String(p.why ?? ""), 240)}. radar flow run ${String(p.run)}; fix what's wrong and start it again, or tell the person`,
      },
      {
        kind: "flow_ended",
        text: (p) =>
          p.parent
            ? null
            : `The ${String(p.flow)} flow's run ${String(p.run)} (${first(String(p.title ?? ""), 80)}) ended at ${String(p.exit)}.`,
      },
      {
        kind: "flow_trigger_limited",
        text: (p) =>
          `The ${String(p.flow)} flow's trigger ${String(p.trigger)} reached its most runs today (${String(p.max)}) and waits until tomorrow. If that's a loop, change the trigger: radar flow show ${String(p.flow)}`,
      },
      {
        kind: "flow_changed",
        text: (p, e) =>
          isPerson(e.actor)
            ? `The person changed the ${String(p.name)} flow (v${String(p.version)}): ${first(String(p.why ?? ""), 200)}. radar flow show ${String(p.name)}`
            : null,
      },
    );
    GLANCE.add(
      '- *Flows*: `radar flow` (work in steps: each step files a ticket, runs another flow, runs branches at once, or asks the person; it leaves by the state it ends in: a ticket\'s, its PR\'s, a result its worker reports with a `Result: <state>` line, the end another flow reached, the answer chosen, or `all:`/`any:`/`<branch>:` states for branches), `radar flow show <name>`, `radar flow runs`, `radar flow run <id>`, `radar flow triggers`. Save one from JSON with `radar flow set <name> --file <path> --why "…"` (`radar workflow states` lists the states; it warns of endings with no exit), start one with `radar flow start <name> --title "…" [--input k=v]… [--brief …] [--repo r] [--stream s]` (its tickets are queued as you, under the same autonomy; a trigger you save starts runs as you), resume a stuck one with `radar flow resume <id> [--at step] [--latest] --why "…"`, stop one with `radar flow stop <id> --why "…"`. A stuck run, and a trigger held at its daily most, are news to you. A locked flow is the person\'s.',
    );
    // Locking a flow decides what the lead may change, so it's the person's; setLocked refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+flows?(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(lock|unlock)\b/,
      reason: "locking or unlocking a flow is the person's. Tell them what you'd lock or unlock, and why",
    });
  },
} satisfies Module;
