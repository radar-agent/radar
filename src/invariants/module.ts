// Invariants: Radar checking its own processes against the rules its incidents taught (invariants.ts), hourly in the
// conductor; the lead hears each break, Home lists it until the person acknowledges it (acks.ts), and `radar eval
// invariants | ack` read and acknowledge them. Without this module none of that runs, and nothing else changes.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { first, NEWS } from "../lead/wake.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { HOME_BROKEN } from "../ui/home.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { evalAck, evalInvariants } from "./cli.ts";
import { watchInvariants } from "./invariants.ts";
import { ackRoute, brokenInvariants } from "./web.ts";

export default {
  id: "invariants",
  doc: "Radar checks its own processes against its invariants hourly; the lead hears each break and Home lists it until you acknowledge it",
  register() {
    CONDUCTOR_JOBS.add({ name: "invariants", run: (c) => void watchInvariants(c.db, nowMs(), c.log, c.cfg) });
    NEWS.add({
      kind: "invariant_broken",
      text: (p) =>
        `Radar broke one of its own rules (${p.invariant}): ${first(String(p.what ?? ""), 200)}. Tell the person; it's a Radar bug (radar eval invariants)`,
    });
    GLANCE.add(
      "- *Radar's own rules*: `radar eval invariants [--since 24h]` (which of its rules Radar's processes broke; a break is a Radar bug to tell the person about, and acknowledging it is theirs).",
    );
    MODULE_COMMANDS.add(evalInvariants);
    MODULE_COMMANDS.add(evalAck);
    UI_ROUTES.add(ackRoute);
    HOME_BROKEN.add(brokenInvariants);
    // Acknowledging takes a break off the person's Home page, so an agent doing it would hide Radar's own bugs. Matches
    // flags between the words (`radar --json eval -- ack`); acknowledgeInvariants refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+eval(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+ack\b/,
      reason:
        "acknowledging a broken invariant is the person's: an agent never takes one off their view. Tell them what broke (they acknowledge it on Home or with radar eval ack)",
    });
  },
} satisfies Module;
