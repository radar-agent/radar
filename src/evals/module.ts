// Evals: Radar measuring how its configurations, roles and skills do, to improve them (docs/plans/evals.md). Today the
// online scorecard (`radar eval scorecard`), read from what's recorded. Without this module every role runs on its
// routes as written and nothing else changes.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { GLANCE } from "../context/briefing.ts";
import type { Module } from "../lib/modules.ts";
import { evalScorecard } from "./cli.ts";

export default {
  id: "evals",
  doc: "how each configuration does on real work, per role and task type, to choose and improve them",
  register() {
    MODULE_COMMANDS.add(evalScorecard);
    GLANCE.add(
      "- *How configurations do*: `radar eval scorecard [--role coder] [--since 30d]` (real runs per role, task type and configuration: handed back, rounds, tokens, cost, time; different configurations got different work, so it points at what's worth testing).",
    );
  },
} satisfies Module;
