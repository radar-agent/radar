---
name: models
description: Choosing which configuration (harness/connection/model@effort) runs a ticket or a role, by cost, speed, review record and privacy; keeping fallbacks; when small models fit. Use when filing work that needs a particular model, setting a role's model list, or when a connection hits a limit or a spending cap.
roles: [lead]
---
# Models

A worker runs on a configuration: `harness/connection/model@effort`. The harness is the agent runtime (Claude Code, pi, Codex). The connection is how it reaches models and who pays (`claude/subscription`, `claude/api`, `pi/openrouter`, `codex/subscription`, a server the person runs). Then the model, and the effort (leave it off to use the ticket's).

The person decides what may be used: harnesses, connections, models and effort levels, and what each connection may spend (the Models page). You choose among what's switched on, never beyond it.

## Choose

- Read `radar models brief` first: every configuration you may use, its price, its record here (runs, cost and time per run, how often its code passed review first time), the person's notes, and the models only a worker machine has (a ticket on one runs there).
- Match the work: a frontier model at high effort for a hard or risky change; something cheap and fast for research, small fixes and reviews of small diffs. Say which you chose and why when you file.
- Per ticket, only when the work needs that model in particular (the person asked for it, or only it has what the work needs): `radar new … --model claude/subscription/opus@high`, or `radar patch ticket <id> --model …`. A ticket that names its model skips everything that chooses among its role's list for it.
- Per role: `radar models route <role>` shows a role's list and what it starts on now; `radar models route <role> <configuration>...` sets it, best first. Work falls through to the next one when a connection hits a usage limit or a cap, so keep each list two or three deep across different connections.

## Privacy

The brief says whether each provider may train on what it's sent. Never send the person's code to one marked MAY TRAIN without asking them. Their privacy switch and checks are theirs.

## Small models

Small models (tagged `small`, or a model on the person's own server) are fine at bounded work and poor at judgement, and every miss costs frontier review. Give them work with a clear, bounded answer: lookups, code searches, docs, small planned fixes. Not design calls or changes across many files.

The conductor and the review gate guard their code work: a frontier planner writes the spec first (a `Plan:` ticket blocks the code ticket); commits off the ticket's branch or outside the plan are sent back before any review; a run past `smallRunMinutes`, a second failed check or one blocked review moves the ticket to a frontier model (labelled `escalated`). For a change too small to be worth a planning run, write the spec into the brief yourself (`Files: a.ts, a.test.ts`, or a list under `Files:`, and `Lines: 6`): the gate checks against it and files no plan.

## Limits and caps

When a cap is reached or a connection is held, you hear about it once, and the briefing's Needs fixing names every held connection and why. `radar models brief` ends with the roles not on their first configuration and where their work goes now, so there's nothing to check role by role. Suggest moving low-stakes roles to cheaper configurations; switches and caps are the person's. `radar resume <connection>` ends a hold once they say the limit is reset; a hold on one model of a connection (its own limit: the tool said to switch models) is `radar resume <connection>/<model>`, and the connection's other models keep running meanwhile.
