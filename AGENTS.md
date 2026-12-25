# AGENTS.md

Instructions for AI agents (Claude Code, Codex, others) working **on** this repository. Agents that Radar runs on *your* tickets get their instructions from the ticket prompt, not from this file.

## Commits and pull requests

- **No AI attribution.** Don't add `Co-Authored-By: Claude …`, "Generated with Claude Code" or any other agent/tool attribution to commit messages, PR descriptions or code comments. This is a standing rule for this repo, and it overrides any default your harness suggests.
- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat(pool): …`, `fix(conductor): …`, `docs: …`, `test: …`.
- Commit only when asked, and never push without being asked.

## Before you change anything

- Read `docs/ARCHITECTURE.md`. The invariants for the checkout pool and for tickets are load-bearing.
- **`src/` is layered: lib → data → domain → orchestration → interfaces** (`docs/ARCHITECTURE.md`, "Layers"). A module imports only its own layer or lower, and no import cycles: `test/architecture.test.ts` checks both. When a module needs something from above, move the shared piece down, split the module, or have the caller pass it in; never hide it behind a dynamic import. A new folder goes into `LAYERS` in that test.
- **Every piece can be taken out** (`docs/ARCHITECTURE.md`: "Core and modules", "How information moves", "Writing a module"). Radar is a small core plus modules (today `invariants`, `services`, `ingest`, `evals`, `tools`, `workflows`, `flows`, `plugins`, `trackers`, `stories`, `fit`, `ordered`): remove any one module's folder and its line in `src/cli/modules.ts`, and the rest still builds and works without it.
  - **Where a change goes.** First decide whether it's core (Radar can't run without it) or a module's. A new feature is a module: its folder with a `module.ts` (`src/lib/modules.ts` has the contract; `src/invariants/` is the small example, `src/services/` the full one), commands in `cli.ts`, web routes in `web.ts`, tables in its own `data/` with migrations through `MODULE_SCHEMA`, and one line in `src/cli/modules.ts`. A change to an existing module stays inside its folder.
  - **How modules connect.** A module's surface is what it adds to the core's extension points (the table in `docs/ARCHITECTURE.md` lists every point, where it's read, and which modules fill it) and the rows and events it writes. Modules share information only through the database and its event log, read through the data layer: never by importing or calling each other. One that builds on another lists it in `needs` and reads what the other recorded.
  - **The rules.** The core never imports a module and reaches it only through an extension point or registry (as harnesses, git hosts and services are reached); modules don't import each other; nothing branches on a module's name; a module keeps its tables, config, commands, routes, briefing, news, policy rules, invariants and docs in its own folder. If a module needs the core to call it somewhere new, add an extension point there (a `point()` beside the code that reads it), never an import.
  - **Check.** `pnpm check:removable` (part of `pnpm check`) must pass, and `radar doctor` names a module that couldn't load. When you touch code listed in `docs/plans/modules.md`, leave it closer to the rule.
- **Disk is a hard constraint.** Don't add any code path that creates checkouts, clones or dependency trees outside the pool, or that deletes large trees outside the trash path. If you touch the pool or the conductor, keep the regression test in `test/conductor.test.ts` passing, and add one for any new way of creating files.
- Don't run real installs or create worktrees in the user's repos to test. Use the temp-dir fixtures in `test/helpers.ts`, and `RADAR_HOME=<scratch dir>` for manual runs.

## Where things are

Read the doc for the system you're changing before you change it, and update it in the same commit when behaviour changes. A doc that's out of date costs the next agent more than a missing one.

| System | Doc | Code |
|---|---|---|
| Records, tickets, the pool, the conductor, machines, the development loop and the review gate, PRs, landing, talking to workers | `docs/ARCHITECTURE.md` | `src/tasks/`, `src/pool/`, `src/conductor/`, `src/machines/`, `src/review/`, `src/prs/` |
| Git host adapters: what one must and may do, what core gives it, adding one | `src/forge/README.md` | `src/forge/adapter.ts`, `src/forge/<name>/`, `src/forge/registry.ts`, `test/forge-contract.test.ts` |
| Models: harness, connection, model, effort; what may be used; what each role runs on; the lead's choice | `docs/MODELS.md` | `src/harness/` |
| Harness adapters: what one must and may do, what core gives it, adding one, verifying it safely | `src/harness/README.md` | `src/harness/kit.ts`, `src/harness/<name>`, `test/harness-contract.test.ts` |
| Worker machines: the hub, joining, assignments, git over HTTP, the worker API boundary | `docs/ARCHITECTURE.md` ("Worker machines") | `src/node/`, `src/conductor/worker-api.ts` |
| What's next, by theme | `docs/ROADMAP.md` | |
| Plans not yet (fully) built: the long-tail adapters, worker machines across a real network, GitLab | `docs/plans/machines.md` | |
| Each ticket's story (its description for people, in sections each rewritten as the picture changes, and notes of evidence), the writer that rewrites it whole at each turning point (a module), and the issue in the team's tracker kept in step with it | `docs/plans/ticket-stories.md` | `src/tasks/story.ts`, `src/tasks/story-notes.ts`, `src/cli/commands/story.ts`, `src/stories/` (the writer), `src/trackers/sync.ts` (describe, comment), `test/story.test.ts`, `test/stories.test.ts` |
| A customer's request from Intercom to merged work (triage, root cause or research, a case in its own team with the work under it, the development loop, a reply), and where each issue sits in the tracker (project, milestone, labels, parent) decided and kept right along the way | `docs/plans/customer-requests.md`, `docs/site/integrations/issue-trackers.mdx` ("Where each issue sits", "A customer's case") | `src/trackers/place.ts`, `src/trackers/issues.ts` (`setTicketPlace`, `placeIssue`, `ticketTracker`), `src/trackers/sync.ts` (the place move, epics filed), `customer-request` in `src/flows/starters.ts`, `test/trackers-place.test.ts`, `test/flows-starters.test.ts` |
| Plan: Radar on your phone (lead, inbox, work), pushes, usage limits before they're hit | `docs/plans/mobile.md` | |
| Replies with a shape (a one-shot role's answer as a checked value), and Radar's commands as typed tools for agents (`mcp__radar__*`, never required: the shell always works) | `docs/plans/tools.md` | `src/harness/reply.ts`, `src/tools/`, `tool` in `src/cli/command.ts` |
| Plan: getting work out of small models (a frontier planner first, code checks before review, moving early) | `docs/plans/small-models.md` | `src/conductor/small.ts` |
| The team's issue tracker (a module: a repo's tracker, a ticket's linked issues with their kinds and roles, what PRs say, issues moved as the work moves), the flow from a request to its answer across services (`docs/plans/linked-work.md`), and keeping Radar's ids out of everything pushed | `docs/plans/trackers.md`, `docs/plans/linked-work.md`, `docs/site/integrations/issue-trackers.mdx` | `src/trackers/` (`tracker.ts` the adapter contract, `<name>/` each adapter), `src/forge/outbound.ts`, `test/trackers.test.ts` |
| Services (a module): the contract, a folder per service, what Radar gives one (commands, connect, MCP servers and sign-ins, who may run what, the lead's briefing), adding one | `src/services/README.md` | `src/services/service.ts`, `src/services/<id>/`, `src/services/index.ts`, `test/services-contract.test.ts` |
| Plan: Slack both ways, Intercom, and the loop from a customer's report to a shipped fix | `docs/plans/inbound.md` | `src/services/` |
| Plan: the usage ledger and Insights page, workstreams (reserved workers), the web UI's look | `docs/plans/insights.md` | |
| Stages, roles chosen per stage, work types and their states, workflows (which role runs each stage per stream and repo, the flow's numbers, the Flow page), and workflows in the workflow language (graphs of typed nodes) | `docs/ARCHITECTURE.md` ("Stages and workflows"), `docs/plans/workflows.md`, `docs/site/automation/flows.mdx` | `src/tasks/stages.ts`, `src/tasks/stage-roles.ts`, `src/prs/work-types.ts`, `src/workflows/`, `src/flows/`, `test/workflows.test.ts`, `test/flows.test.ts` |
| Plan: matching work to configurations (each task's kind, difficulty and size on a 1–100 scale, each configuration's ability and horizon learned from its runs with public benchmarks as priors, choosing by fit and expected cost, and reducing or splitting work no configuration can do, recursively) | `docs/plans/matching.md`, `docs/site/automation/task-profiles.mdx` | `src/fit/` (the module: profiles, outcomes, the reference set, abilities learned in `learn.ts`, its sources in `sources/`, `radar fit`), `src/tasks/rubric.ts` (`WORK_KINDS`, `DIFFICULTY_FACETS`), `src/harness/priors.ts` (`ABILITY_PRIORS`, `MODEL_FACTS`), `src/harness/pick.ts`, `src/harness/routes.ts` (route advisors, `route_chosen`), `src/evals/scorecard.ts`, `src/conductor/small.ts`, `test/fit.test.ts`, `test/fit-learn.test.ts`, `test/fit-abilities.test.ts` |
| Radar improving itself (the evals module: the scorecard, `radar improve`, experiments on real work, applying what wins and telling you; later, tuning and creating roles) | `docs/plans/evals.md` | `src/evals/`, `src/stance/evals.ts` (the fresh-eyes reviewer) |
| How the lead works, in its own words (its map, "Your controls, at a glance": one short line per area naming its main commands and the skill with the rest; a new lead-facing command goes in that area's skill, and on the map only if the lead needs it daily; a module adds its line with `GLANCE` and its skill with `DEFAULT_DIRS`, `roles: [lead]`), and how any agent finds what it doesn't see (`radar find`, skill hints on a run's task) | `defaults/prompts/operating.md`, `defaults/roles/lead.md`, `defaults/skills/` | `src/context/situation.ts` (its briefing), `src/lead/wake.ts` (its news), `src/context/compile.ts`, `src/context/find.ts`, `test/guidance.test.ts` |
| The data layer: the connection, migrations, `tx`, `event()`, one adapter per table, queries; no SQL anywhere else | `docs/ARCHITECTURE.md` ("Data layer"), `CONTRIBUTING.md` | `src/data/`, `test/architecture.test.ts`, `test/data-contract.test.ts` |
| Who may do what | `src/policy/policy.ts` (each rule says why), `src/hook/hook.ts` (every agent tool call goes through it) | `test/stance-policy.test.ts`, `test/routes.test.ts`, `test/tell.test.ts` |
| Plan: workflows Radar designs and tunes: script roles, typed handoffs and inserted stages, narrow roles and replays, the visual editor | `docs/plans/workflows.md` | `src/workflows/` |
| The workflow language: typed node graphs (the document, the checker, operations, the node-type catalog), the engine, versions and who may change them, numbers; the plan for plugin node types, outside events and the development loop as a workflow | `docs/plans/workflow-language.md`, `docs/ARCHITECTURE.md` ("Stages and workflows"), `docs/site/automation/flows.mdx` | `src/lib/workflow-doc.ts`, `src/lib/expr.ts`, `src/nodes/`, `src/flows/` (`run.ts` the engine, `store.ts` saves and versions, `nodes/` the core node types, `events.ts` the inbox of typed events), `src/plugins/nodes.ts` (plugins' node types), `src/tasks/loop.ts` (the loop's decisions, limits and extension points), `src/conductor/steps.ts` (the loop's steps), `src/flows/loop.ts` (a ticket's loop on the graph), `src/flows/decisions.ts`, `src/flows/loop-path.ts`, `test/flows.test.ts`, `test/flows-loop.test.ts`, `test/flows-events.test.ts`, `test/flows-improve.test.ts`, `test/flows-development.test.ts`, `test/flows-nodes.test.ts` |
| Plan: plugins and skills: Claude Code's plugin format plus `metadata.radar` for requirements; checking, installing and running them on any harness | `docs/plans/plugins.md` | `src/context/compile.ts`, `src/node/skills.ts` |
| Modules: the core, the modules, every extension point and who fills it, how information moves, writing a module, and the refactors still to come | `docs/ARCHITECTURE.md` ("Core and modules", "How information moves", "Writing a module"), `docs/plans/modules.md` | `src/lib/modules.ts`, `src/cli/modules.ts`, `src/<module>/module.ts`, `test/architecture.test.ts`, `scripts/check-removable.ts` |
| The docs site (radar-agent.dev): its pages, the reference generated from code, the checks on them | `docs/plans/docs.md`, `site/AGENTS.md` | `docs/site/` (the pages), `site/` (the app), `scripts/docs/` |

## Radar's own processes: definitions, invariants, incident replays

The conductor, the PR follower, holds and step-backs are processes that run unattended for hours. Their bugs don't show in a unit test of one call; they show as a sequence going wrong (a refresh counted as a round, a hold lifted by the wrong exit). Three things guard them, and a change to any of these processes keeps all three true.

**Definitions.** Use these words in exactly this sense, in code, comments and events:

- **Radar** (the agent): the one the person talks to, in charge of the whole operation and answerable for every project, workstream and PR it drives. Its role is `lead` (`agent:lead`), so code and these docs call it "the lead"; in anything the person or an agent reads, it's Radar. The person is the only one above it: they set direction and the limits (autonomy ceilings, pins, person-only settings).
- **The person**: the human Radar works for, named on the `me` note (`human:<user>` in the event log). What they say anywhere is direction Radar takes in and turns into the system's state (stream goals, holds and autonomy, tickets and briefs, settings, rules): nothing acts on chat alone.
- **Lead** (of a worker): who a worker reports to, files proposals with and asks first. Today Radar leads every workstream, so every worker's lead is Radar. Write worker-facing text as "your lead (today, Radar)", not as if the two were the same thing.
- **Team lead** (later, not built): a lead for one workstream or project, answerable for that alone and reporting to Radar, which stays responsible for everything (docs/plans/driving.md, "Teams of leads").
- **Run**: a worker's claim of a ticket, from `claimed` to `released`. Nothing else is a run.
- **Round** (on a PR): a run of the PR's own ticket that ended (`pr_round`). Queuing or refreshing a round (`pr_round_queued`) is not a round, and nothing may count it as one.
- **Agent down**: the agent itself can't work (a usage limit, a lost login), whatever the ticket. Known by its message (`isAgentDown`), however long the run lasted. It costs the ticket no attempt.
- **Quick death**: a run that failed within `QUICK_CRASH_MS` having spent nothing. Evidence the agent is failing, not proof of why.
- **Hold**: the conductor starting no workers on a connection, or on one model of it when the limit is that model's own, because the agent is down or failing (`workers_held`); it ends at the limit's reset, after `HOLD_MS`, with `radar resume`, or for one connection or model with a `limit_lifted` (a limit check that went through, or `radar resume <connection>[/<model>]`). Whether a configuration is held is one question, `routeHold`.
- **Probe**: after a hold, one worker goes first on what was held; more start once it has lasted past the quick-crash window. Only a run claimed after the failure counts, as the probe or as proof: one that began before it shows nothing.
- **Finding** (on a PR): one check, one review thread (by thread id), one review that requests changes (by its id: the same reviewer's next one is another finding), or one merge queue removal (by its reason and the merge group's failing checks). It "comes back" when it has something new after a round ran on it.
- **Step-back**: a read-only pass filed instead of another round, when rounds that ran aren't converging.
- **Configuration**: what an agent runs on, `harness/connection/model@effort` (`claude/subscription/opus@high`). The code calls it a route (`Route`); a role's **routes** are its configurations, best first. See `docs/MODELS.md`.
- **Connection**: how a harness reaches models and who pays (`claude/subscription`, `pi/openrouter`, a server). Holds and spending caps belong to a connection (`accountOf`), or a hold to one model on it, never to a harness or the whole system.
- **Switched on**: all four layers allowed by the person (`layerOff` returns null). Nothing may start an agent on a configuration that isn't, whatever a list says.
- **Proposal** (a ticket): something an agent other than the lead filed. It sits in `backlog` labelled `proposed` until the lead or the person queues it (`canQueue`).
- **Lands locally**: a ticket whose work is never pushed and opens no PR, put on its base by `radar land` (`landing()`). Only a ticket with a base other than its own branch can: a PR's rounds work the PR's branch, so their work is the PR's, whatever the stream or repo says. Everything that decides whether work lands locally asks `landing()`.
- **Shepherded** (a PR): Radar spends workers on it. A PR that isn't is only read and shown.
- **Workstream** (stream): a named group of tickets with workers (`reserve`) and checkouts (`checkouts`) set aside for them (`src/tasks/streams.ts`). Which stream a ticket is in is resolved when read (`streamOf`), never stored; a ticket's own `stream` is only an explicit choice. **General** is everything no stream matches. A stream's worker or checkout used by another stream's ticket, or General's, is **lent**, and only while the owner lends and has nothing ready.
- **Machine**: where a worker runs. Today only `local`; its switch, worker cap and labels decide placement.
- **Stage**: what a run does in the flow of work (build, research, plan, pr-round, stepback, gate-review, …; `src/tasks/stages.ts`), apart from the **role** that does it. A ticket stores its stage (`tickets.stage`; null is build in a repo, research outside one), and code asks the stage, never the role. Which role runs a stage is chosen when the run starts (`chooseRole`) and kept on the run's `workers` row.
- **Workflow**: the rules that choose which role runs each stage for some streams and repos (the `workflows` module, `radar workflow`). Every change is a version (`name@version`, kept on each run it chose); the lead changes them, and one the person locks only the person changes.

**Invariants** (`src/invariants/invariants.ts`, and a module's own through `INVARIANT_RULES`): rules about the event log that must never be broken, each named for the incident that taught it. They run after every incident replay, and live: `radar eval invariants [--since 24h]`, and the conductor checks hourly and tells the lead when one breaks. The person (only) acknowledges a break on Home or with `radar eval ack`, which takes it off Home until it breaks again. A new class of mistake gets an invariant.

**Incident replays** (`test/incidents/*.ts`, run by `test/incidents.test.ts`): each re-runs something that went wrong in production through the real code, with the simulator in `test/sim.ts` playing GitHub, the agent and the clock. When a Radar process misbehaves:

1. Write the replay first, from the event log (`radar events`, `radar logs`, the database), and watch it fail. Use the real inputs: copy the agent's exact error text, the PR's real shape (threads, lines, checks), the real times.
2. Assert what should have happened, in the replay's own words.
3. Fix the code until the replay and every invariant pass. If the mistake is a class (not a one-off), add the invariant, and check it against the live database to see it would have caught the incident.

The simulator drives the same functions production uses (`tick`, `syncPrs`, `recordExit`/`handBackExit`, `release`, `queueRound`, `acceptProposal`). If a replay needs a shortcut around them (a raw `UPDATE`), that's a sign the production path isn't factored to be driven: refactor it instead. A test that fakes the event under test (marking a ticket `done` instead of running it) is how the round-counting bug passed its tests.

## Changing models, harnesses or how agents start

- Every path that starts an agent picks its configuration through `routesFor` + `pickRoute`, passing `layerOff` (the person's switches) and holds per connection. That covers the conductor, `runRole`, the lead and anything new.
- Anything that records an agent stopping records its connection (`account`); anything that reads holds passes one.
- Never branch on a harness's name. Ask its adapter (`adapter(name)` in `src/harness/registry.ts`): its label, effort levels, environment, hook format and what it `supports`. A new harness is one adapter in `src/harness/<name>/`, built from the kit (`src/harness/kit.ts`: tool aliases, the Claude-style hook dialect, headless runs from the stream) and listed in `ADAPTERS`. If a new harness needs a change outside its folder, prefer growing the kit or the adapter interface over a special case.
- A harness adapter must:
  - pass the model, connection and effort it's given;
  - send every tool call through `radar hook pre-tool --harness <name>`, and answer in its harness's format (`hook`);
  - deliver mid-run messages;
  - deliver the lead's news as its turn ends (`hook.stop`), so no lead depends on remembering to listen; one that can wake itself when idle delivers from there too (see "How the lead hears news" in `docs/ARCHITECTURE.md`);
  - report a failed model call as a failure (pi and Codex can exit 0 when one fails).

  The checklist for adding one is in `src/harness/README.md`, and `test/harness-contract.test.ts` checks every adapter against this list.
- Spend real money only on purpose: model tests run against `RADAR_HOME=<scratch dir>` and a cheap model, and never write the person's `~/.pi` or `~/.radar` (set `PI_CODING_AGENT_DIR` to a temp dir, as `test/ui.test.ts` does).

## Writing comments

A comment says what the code can't: what a symbol does when its name leaves it ambiguous, a contract or invariant another module relies on, or why non-obvious code is deliberate, stated as a present-tense fact. Write for a reader long after this change: no history ("before", "used to", "once", dates, incident stories), no restating the code, no defending your choices. The story of a change goes in its commit, PR and its `changes/` file; an incident goes in its replay and its invariant. Keep each to one to three lines.

## Writing Markdown

Don't hard-wrap prose. Write each paragraph, list item and blockquote as one line, and let the reader's screen wrap it: a line break inside a paragraph shows as a break in some views (GitHub comments, editors, terminals). Code blocks and tables keep their lines.

## The user docs (docs/site/)

The pages at radar-agent.dev live in `docs/site/`, so a change and its docs land in one pull request. Write and edit them with the `writing-docs` skill (`.claude/skills/writing-docs/SKILL.md`): plain words first for someone new, exact detail after for a developer, every claim checked against the code. Update them in the same commit when you change anything a user types or sees: a command or flag, a setting or its default, a record field, a harness, connection or provider, a port, path or file Radar creates, or output a page shows as expected. The command and config reference are generated from the code (`scripts/docs/generate.ts`); don't hand-write either. `node scripts/docs/check-snippets.ts` fails on a `radar` command, setting or config example in the docs that no longer exists. To see the site: `pnpm --dir site install && pnpm --dir site dev`.

## Done means

`pnpm check` passes (lint, typecheck, tests and the docs snippet check; `pnpm format` fixes formatting), and new behaviour has a test. No runtime dependencies beyond TypeBox (the database contracts) without a strong reason (see `CONTRIBUTING.md`). No SQL outside `src/data/` and modules' own `data/`, no import cycles, no import up a layer, no import of a module from outside its folder (`test/architecture.test.ts`), and every module removable (`pnpm check:removable`). A user-visible change updates `docs/site/` and adds its own file to `changes/` (`changes/README.md`; never edit `CHANGELOG.md` directly, so pull requests merge in any order), and `node scripts/docs/check-snippets.ts` passes.
