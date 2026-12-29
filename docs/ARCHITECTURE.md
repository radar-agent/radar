# Architecture

Radar builds a workflow for the work you describe, and runs it. Underneath, Radar is a small **core** plus **modules**. The core runs work. It keeps the records and the event log, starts workers on tickets in reusable checkouts, and checks every tool call an agent makes. Everything else Radar knows or does is a module. A module plugs into the core through named **extension points**, and it can be taken out. Remove a module's folder and its one line in the list of modules, and Radar still builds, starts and works, without that one thing.

This page starts with the map: what the core is, what each module adds and where, and how information moves between them. Then it goes through the core's parts in detail.

```
  the person (CLI, web UI, Radar's tab)        Radar (the lead)
      │                                              │
      ├─────────────── radar commands ───────────────┘
      │
┌─────┼───────────────────────── core ───────────────────────────────┐
│     ▼                                                              │
│   records ───► conductor ───► worker ───► review gate ───► PR      │
│   (tickets)    (each tick)    an agent         or landing          │
│      ▲             │          on a harness,                        │
│      │             │          in a pooled checkout                 │
│      │             │             │ every tool call                 │
│      │             │             ▼                                 │
│      │             │          hook + policy                        │
│      │             ▼             ▼                                 │
│   data layer: radar.db (tables + the append-only event log)        │
│                                                                    │
│   extension points: CONDUCTOR_JOBS · NEWS · BRIEFING · MCP_SOURCES │
│   ROUTE_ADVISORS · BASH_RULES · MODULE_SCHEMA · INVARIANT_RULES …  │
└───────────────────┬─────────────────────────┬──────────────────────┘
                    │ register() adds         │ reads and writes
                    │ to the points           │ rows and events
┌───────────────────┴───────── modules ───────┴──────────────────────┐
│ invariants services ingest evals tools workflows flows plugins     │
│ trackers fit                                                       │
└────────────────────────────────────────────────────────────────────┘
```

## Core and modules

**The core** is what Radar can't run without. It declares the extension points, and it's made of:

- the home and `config.json` (`src/lib/`)
- the data layer and event log (`src/data/`)
- tickets, relations and runs (`src/tasks/`)
- the checkout pool (`src/pool/`)
- the conductor's loop and the worker's run (`src/conductor/`)
- the harness adapters, and how a configuration is chosen (`src/harness/`)
- the hook and the policy engine (`src/hook/`, `src/policy/`)
- what an agent starts with (`src/context/`)
- the lead's sessions and news (`src/lead/`)
- the CLI and web UI, which host the modules' commands and pages (`src/cli/`, `src/ui/`)

**The modules** today, each in its own folder with a `module.ts`:

| Module | What it gives | Extension points it fills | Its own | Without it |
|---|---|---|---|---|
| `invariants` (`src/invariants/`) | Radar checks its own processes hourly against the rules its incidents taught. The lead hears of each break, and Home lists it until the person acknowledges it. | `CONDUCTOR_JOBS`, `NEWS`, `GLANCE`, `MODULE_COMMANDS`, `UI_ROUTES`, `HOME_BROKEN`, `BASH_RULES` | `radar eval invariants` and `radar eval ack`. The invariants list (`invariants.ts`) and acknowledgements (`acks.ts`). | Nothing checks Radar's processes live. Every other module's invariants go unchecked too. |
| `services` (`src/services/`) | Connected services (Slack, Linear, Google, Intercom) and the person's MCP servers. It gives their commands, their sign-ins (`radar mcp login`, `radar mcp-proxy`), the outbox, and what the lead is told about them. | `MODULE_COMMANDS`, `HELP_SECTIONS`, `UI_ROUTES`, `INBOX_SOURCES`, `OPERATING`, `BRIEFING`, `SETUP_PROBLEMS`, `CAPABILITIES`, `MCP_SOURCES`, `NEWS`, `CONDUCTOR_JOBS`, `TOOL_GUARDS`, `BASH_RULES`, `DEFAULT_DIRS` | `radar connect`, `radar services`, `radar mcp …`, `radar outbox` and `radar <service> <verb>`. One folder per service, listed in `index.ts`. | No services, and none of the person's MCP servers. The lead is told nothing about them. |
| `ingest` (`src/ingest/`) | Meetings and messages coming in, read in a tab of its own for what they promise, decide and teach. Each source is read by one reader at a time, the one that claims it first, and recorded once (`claims.ts`). | `PIPELINES`, `JOB_TABS`, `CONDUCTOR_JOBS`, `BRIEFING`, `MODULE_SCHEMA`, `INVARIANT_RULES`, `MODULE_COMMANDS`, `HELP_SECTIONS`, `UI_ROUTES`, `EVENT_TYPES`, `GLANCE` | `radar ingest …`. The `service.inbound` event type (`event-types.ts`). Its claims table (`data/`) and the `meeting-read-once` invariant (`invariants.ts`). | A meeting or message a service hands over is dropped, because no pipeline takes it. Its table stays, unread. |
| `evals` (`src/evals/`) | Radar's recursive self-improvement (RSI) loop. It measures how each configuration does on real work (`radar eval scorecard`). It improves how roles run, within the person's limits (`radar improve`). It tests other configurations, versions of a role, and another role at a stage, on real tickets. The tuner role proposes those tests, and `radar improve history` shows each role's record. | `MODULE_SCHEMA`, `INVARIANT_RULES`, `ROUTE_ADVISORS`, `ROLE_ADVISORS`, `CONDUCTOR_JOBS`, `MODULE_COMMANDS`, `NEWS`, `GLANCE`, `CAPABILITIES`, `BASH_RULES`, `DEFAULT_DIRS`, `ROLE_NOTES` | Its tables and migrations (`data/`), three invariants (`rules.ts`), and the tuner role (`defaults/roles/tuner.md`). | Every role runs on its routes as written. The module's tables stay, unread. |
| `tools` (`src/tools/`) | Radar's most-used commands as typed MCP tools for agents (`mcp__radar__done`, `…__note`, …). Each call is checked before it runs. | `MODULE_COMMANDS`, `CALL_AS`, `MCP_SOURCES`, `OPERATING` | `radar tools serve`. Hidden, `tools call` and `tools list`, which run each call and list on the code on disk. | Agents type the same commands in their shell. |
| `plugins` (`src/plugins/`) | Plugins in Claude Code's format (`.claude-plugin/plugin.json`, or Codex's), with what each needs in `metadata.radar`. Their skills (`<plugin>:<skill>`) and roles (`agents/*.md`) are a layer under the person's and over Radar's own. Each is checked against where it runs: platform, runtimes, programs, setup steps, packages, settings, harness abilities and services. The module gives the commands that make a plugin ready. It installs a plugin into its data folder and keeps its settings, with sensitive ones in the vault. It runs a plugin's commands, and gives its MCP servers and `bin/` to the roles that use it. It also gives plugins' node types for workflows (`metadata.radar.nodes`, `nodes.ts`). | `LAYER_SOURCES`, `MODULE_SCHEMA`, `MODULE_COMMANDS`, `HELP_SECTIONS`, `ROLE_NOTES`, `GLANCE`, `OPERATING`, `BRIEFING`, `SETUP_PROBLEMS`, `DOCTOR_CHECKS`, `MCP_SOURCES`, `AGENT_PATH`, `BASH_RULES`, `HOME_WRITABLE`, `SKILL_NOTES`, `ROUTE_ADVISORS`, `PLACEMENT_RULES`, `CONDUCTOR_JOBS`, `UI_ROUTES`, `NODE_SOURCES`, `DEFAULT_DIRS` | `radar plugin …`, the Plugins page and plugins' own pages (`web.ts`, `pages.ts`). Built-in plugins are in `defaults/plugins/` (read only), yours in `~/.radar/plugins/`, and Radar's drafts in `~/.radar/plugins-drafts/`. Their data is in `~/.radar/plugins-data/<name>/`, and shims for their `bin/` in `~/.radar/plugins-bin/`. Its tables (`data/`). | Plugins are folders nothing reads. Every other skill and role works as before. |
| `workflows` (`src/workflows/`) | Which role runs each stage of the work, per stream and repo, as rules tried in order. A rule can match the state its work is in, a failing check's name, a label or the title. Every version is kept. A rule also chooses which development workflow its streams' and repos' tickets run. It adds the flow's numbers per stage and workflow, and the Flow page. | `MODULE_SCHEMA`, `STAGE_ROLES`, `LOOP_CHOICE`, `MODULE_COMMANDS`, `UI_ROUTES`, `CAPABILITIES`, `NEWS`, `GLANCE`, `BASH_RULES`, `DEFAULT_DIRS` | `radar workflow …`. Its tables (`data/`). | Every stage runs the role it names, and every ticket's loop runs the shipped `development`. Its tables stay, unread. |
| `flows` (`src/flows/`) | Workflows in the workflow language: graphs of typed nodes. The core node types are in `nodes/`: an agent's ticket, a script, an ask, a switch, a wait, a signal, a group, a loop, another workflow, and triggers by hand, on a schedule or on an event. Every save is checked whole and kept as a version, with a live alias, drafts, promote, rollback and restore. Who may change what is set by autonomy, and by the person's lock. The conductor moves runs on as a token engine. Numbers are kept per workflow and node, against its goal. Radar's own events become typed events (`event-types.ts`), read into an inbox. Flows in the old step format are converted once. It adds the Flow page's workflows, and editing one on its canvas. Every gesture there is an operation, applied and checked by `POST /api/flows/apply` before anything is saved. | `MODULE_SCHEMA`, `NODE_TYPES`, `EVENT_TYPES`, `MODULE_COMMANDS`, `UI_ROUTES`, `HOOK_ROUTES`, `CONDUCTOR_JOBS`, `NEWS`, `GLANCE`, `INVARIANT_RULES`, `BASH_RULES`, `LOOP_DECISIONS`, `LOOP_RUNNERS`, `DEFAULT_DIRS`, `FIND_SOURCES` | `radar flow …`. A workflow's webhooks at `/hooks/flow/<workflow>/<node>` (`webhooks.ts`). Its tables (`data/`) and the `flow-moves` invariant (`invariants.ts`). The asks it files (`flow-run:<id>` in their context). `flow_signal` events. | Tickets a workflow filed and asks it opened stay as they are. Nothing moves a run on or fires a trigger. The catalog has only what other modules add. Nothing runs the development loop: an agent's hand-back waits in review unchecked, PRs are only read, and `radar doctor` warns. Its tables stay, unread. |
| `trackers` (`src/trackers/`) | The issue tracker each repo's team uses (Linear). Each has one adapter in `src/trackers/<name>/`, and the contract is in `tracker.ts`. It gives the records tickets link to (`docs/plans/linked-work.md`). A ticket can have any number of links, each with a kind and a role (finishes, part of, context). An issue is filed where the repo and its stream say (team, project, milestone, labels). It's laid out as a summary, what done looks like, and collapsed Agent notes. One filer works on a ticket at a time, or the ticket is marked internal, with why. A PR names its issue in its title. Its body closes the issue only when its ticket is the last open one finishing it, and otherwise names it. A PR is refused where the repo requires issues and the work has none. Issues move to In Review when their PR opens and to Done when it merges, unless the tracker moves its own. A parent closes once every child is settled, which means deployed where its workflow records deploys. Blocking and parent relations are mirrored. An issue Radar filed and the lead replaced is marked a duplicate. Each change is retried until it goes through. Linked records are read again hourly for workers, who may comment only on their own ticket's. | `MODULE_SCHEMA`, `MODULE_COMMANDS`, `HELP_SECTIONS`, `NEW_TICKET_OPTIONS`, `PR_OPENING`, `PR_GAPS`, `TICKET_FACTS`, `TICKET_CONTEXT`, `TOOL_GUARDS`, `INVARIANT_RULES`, `CONDUCTOR_JOBS`, `BRIEFING`, `NEWS`, `GLANCE`, `OPERATING`, `DEFAULT_DIRS` | `radar tracker …`, `radar issue …`, and `radar new`'s `--issue` and `--internal`. Its tables (`data/`). The `issue-filed-once` invariant. | Tickets have no linked records, PRs open as written, and nothing moves in a tracker. Its tables stay, unread. |
| `stories` (`src/stories/`) | The story writer. Agents set a ticket's story one section at a time; this rewrites the whole story from the ticket's record at its turning points (filed, a step-back decided, its PR opened or closed, its work landed, done or cancelled), or after 30 minutes with no change, so it reads as one current account. It runs as the `story` stage (the `storyteller` role), in a `stories` tab the conductor opens when one is ready. | `MODULE_SCHEMA`, `STAGES`, `MODULE_COMMANDS`, `JOB_TABS`, `CONDUCTOR_JOBS`, `GLANCE`, `DEFAULT_DIRS` | `radar story rewrite <ticket>\|--due`. Its due list (`data/`) and the storyteller role (`defaults/roles/storyteller.md`). | Sections are still set, shown and synced to the tracker, but never rewritten as a whole. Its table stays, unread. |
| `fit` (`src/fit/`) | Matching work to configurations, steps 1 to 4: recording, learning, choosing, and reducing or splitting what nothing clears (`docs/plans/matching.md`). Each ticket has a profile: its kind of work, the facets its difficulty is scored from, and its size from an expert's time. The profile is given when the ticket is filed (`radar new … --kind --facets --size`), changed with `radar fit score` or `radar patch ticket`, and lowered when a plan for it lands. Every scoring is kept. Each ticket's work gets a graded outcome once it ends: done without escalation, the gate first time, actionable PR rounds, step-backs, held up for 14 days. Outcomes are versioned. The reference set holds the scale steady (`radar fit reference freeze\|rescore`), and `radar fit report` shows the results. Each configuration's ability per kind and horizon is fit daily from those outcomes, in layers (model × kind, harness, harness × model, effort, connection). Public priors (Epoch AI) and model facts (OpenRouter, models.dev) are read daily, and each fit is kept 90 days. See `radar fit abilities`, `radar fit priors [refresh]` and `radar fit compare`. `radar fit compare` gives an off-policy estimate from the logged choices, and compares fit's own logged choices with what ran. Fit is the first route advisor in the chain. Among a role's configurations that can run, it chooses by the kind's needs, the person's floors on p20 fit (by risk and checkability) and expected cost. It uses Thompson draws, with a minimum share each. It runs in shadow, logged on `route_chosen`, until the person sets `radar fit routing on`. See `radar fit why`. With routing on, work no configuration clears is never started as it is. Work that's too difficult is reduced: research, then a plan on the strongest configuration, then it's rescored. Work that's too big is split into chunks: disjoint ones side by side, overlapping ones in order, then an `integration-check` stage. Stop rules in code (depth, progress, one budget per tree, escalate before going deeper, beyond every model) end it in a question to the lead or the person. See `radar fit tree`, `radar fit run` and `radar fit limits`. | `MODULE_SCHEMA`, `WORK_KINDS`, `DIFFICULTY_FACETS`, `RESOURCE_FIELDS`, `ABILITY_PRIORS`, `MODEL_FACTS`, `ROUTE_ADVISORS`, `PREPARE_FIRST`, `MOVE_UP`, `STAGES`, `CONDUCTOR_JOBS`, `NEWS`, `INVARIANT_RULES`, `BASH_RULES`, `MODULE_COMMANDS`, `GLANCE`, `OPERATING`, `TICKET_NOTES`, `DEFAULT_DIRS` | `radar fit …`. Its tables (`data/`): profiles, outcomes, the reference set, priors, facts, sources, fits, abilities, and its settings (routing, floors). The five kinds and facets (`kinds.ts`). The sources (`sources/`). The fit itself (`learn.ts`), the off-policy estimate (`ips.ts`), and the chooser (`route.ts`, `settings.ts`, `log.ts`). Reducing and splitting (`reduce.ts`, with its tree in `fit_tree`). The `route-logged`, `fit-floor` and `fit-no-fit-held` invariants. | Tickets carry no profile. Nothing is graded, learned or chosen by fit, and nothing is reduced or split. Routing and the scorecard are as before. Its tables stay, unread. |
| `ordered` (`src/ordered/`) | Folders whose entries must be merged in the order of their names, such as a repo's migrations. The repo setting is `ordered_paths`. A PR that adds an entry there sorting before one its base has is in conflict with its base, though git merges the two cleanly. The module reads from the repo's clone. It fetches the base at most every 5 minutes, and a head only when missing. Each answer is kept for its head and base. | `MODULE_SCHEMA`, `RESOURCE_FIELDS`, `PR_CLASHES` | `radar repo set <repo> --ordered_paths db/migrations`. Its table (`data/`). | Such a PR reads as the git host says. Its table stays, unread. |

Modules don't import each other, and the core never imports a module. `radar doctor` names a module that couldn't load, and why.

### The extension points

An extension point is a typed list, declared with `point<T>(name)` (`src/lib/modules.ts`) beside the core code that reads it. A module adds to it in its `register()`. The core reads `list()`, or `owned()` to know which module gave each item. When no module adds to a point, it's empty and the core does without.

| Point | Declared in (read by) | What a module adds |
|---|---|---|
| `CONDUCTOR_JOBS` | `src/conductor/jobs.ts` | Work on each pass of the conductor's loop |
| `JOB_TABS` | `src/herdr/session.ts` | A tab its conductor job opens in Radar's workspace |
| `NEWS` | `src/lead/wake.ts` | A kind of news for the lead, and how it reads |
| `BRIEFING`, `SETUP_PROBLEMS` | `src/context/briefing.ts` | A section of the lead's briefing. Problems to fix in its setup. |
| `CAPABILITIES` | `src/context/capabilities.ts` (`radar autonomy`, the lead's briefing and news) | Something Radar may do on its own, what decides it, and where it stands now |
| `GLANCE`, `OPERATING` | `src/context/briefing.ts` | Its one short line on the lead's map ("Your controls, at a glance"), naming its main commands and its skill. A short standing instruction for the lead. The detail goes in the module's skill (`DEFAULT_DIRS`), which the lead loads when it does that work. `test/guidance.test.ts` holds both to a size. |
| `FIND_SOURCES` | `src/context/find.ts` (`radar find`) | What `radar find` searches besides commands, skills and settings (the flows module: node types and starter workflows) |
| `MODULE_COMMANDS` | `src/cli/command.ts` (`commands()`) | Its commands. A command with a `tool` declaration also becomes an agent tool. |
| `HELP_SECTIONS` | `src/cli/help.ts` | A section of `radar help` (`after` places it) |
| `UI_ROUTES` | `src/ui/routes.ts` | Its web API routes: JSON, or a `RawResponse` (a picture, a page). An `open` route is checked before the session, and proves itself with a link the server signed. |
| `HOOK_ROUTES` | `src/forge/hooks.ts` (the conductor's webhook listener on `hookPort`, started once a git host or a route wants it) | A webhook it receives at `/hooks/<path>`. It says whether anything is set up to send to it, and takes each delivery, whose signature it checks itself (`flows`: a workflow's `core/webhook` nodes). |
| `HOME_BROKEN` | `src/ui/home.ts` | What Home lists as broken |
| `INBOX_SOURCES` | `src/inbox/inbox.ts` | A kind of item in the person's inbox |
| `BASH_RULES` | `src/policy/policy.ts` | A refusal for its own commands, with why |
| `CALL_AS` | `src/policy/policy.ts` | A tool call that stands for another, judged and recorded as that one (`mcp__radar__note` is `radar note`) |
| `TOOL_GUARDS` | `src/hook/guards.ts` | A check on its own tool calls in the hook |
| `MCP_SOURCES` | `src/harness/mcp.ts` | MCP servers for a role, in the harness-neutral shape every adapter translates |
| `ROUTE_ADVISORS` | `src/harness/routes.ts` | Which configuration a conductor run tries first, within the person's switches and holds. Also which version of its role the run starts as (`variant`, kept on the run's `workers` row). Advisors form a chain in `order`, lowest first. Each gets the list the one before left, with the run's stage, `blocked`, the estimates and the chance so far. `blocked` is the pick's own check, so an advisor can pass over what can't start now. An advisor may filter, reorder or add, but never add back what an earlier one dropped. What each said is kept on `route_chosen`. |
| `PREPARE_FIRST` | `src/conductor/small.ts` (`prepareFirst`: the conductor, after a run's configuration is chosen and before it starts) | Work to file and wait on before a ticket runs, with why (the fit module: research, a plan or a split for work no configuration clears). The conductor starts nothing for that ticket on that pass. |
| `MOVE_UP` | `src/conductor/small.ts` (`movesUp`: the review gate's code checks and blocked reviews) | Work that moves to a stronger configuration after failing twice on one, beside work bound for a small model (the fit module: a chunk it split) |
| `STAGES` | `src/tasks/stages.ts` (the role chooser, the ledger, `radar workflow`) | A stage of its own: what it does, the role it runs by default, whether a worker or a one-shot runs it, and where its work goes next (the ingest module's meeting and triage) |
| `STAGE_ROLES` | `src/tasks/stage-roles.ts` (`chooseRole`) | Which role runs a stage for some work, and where that comes from (the workflows module) |
| `TASK_KINDS` | `src/tasks/kinds.ts` (`taskKind`: the evals module's scorecard, experiments and changes, asked first) | A ticket's kind of work (`fix`, `migration`…), for numbers kept per kind. With no answer, each reader infers one itself. |
| `NODE_TYPES` | `src/nodes/types.ts` (the checker, `radar flow types`, the flows module's engine) | A node type a workflow can use: its params, ports and outcomes, and how it's checked, started, polled and cancelled (the flows module's core types) |
| `NODE_SOURCES` | `src/nodes/types.ts` (`readNodeSources`, called by the checker and the engine) | Node types read for a home when they're asked for. The plugins module gives plugins' nodes from their manifests (`plugins`). The services module gives each listed tool of a connected MCP server as `mcp/<server>/<tool>@1`, called as the run's author through `radar mcp call` (`services`, `src/services/nodes.ts`). |
| `LOOP_DECISIONS` | `src/tasks/loop.ts` (`decide`, called where the loop decides: Radar's checks and blocked reviews in `src/conductor/steps.ts`, the gate in `src/review/gate.ts`, a PR's step-back in `src/prs/stepback.ts`, landing) | Observers of each decision, never changing it. A decision a workflow's node made carries its run and node. The flows module keeps each (`loop_decided`), with its facts and limits. |
| `LOOP_RUNNERS` | `src/tasks/loop.ts` (`loopOwner`: `finishRun` in `src/conductor/worker.ts` offers a hand-back to the owner first; the PR follower in `src/prs/prs.ts` leaves step-backs and rounds to it; `claim` in `src/tasks/tickets.ts` tells it; the conductor's tick and each read of the PRs run its `pass`) | What runs a ticket's development loop: the flows module, for every development ticket. Its `limits` are the loop's params for the ticket. Without one, nothing does: a hand-back waits in review unchecked (`unsettled`), PRs are only read, and `radar doctor` warns (`loopRuns`). |
| `LOOP_CHOICE` | `src/tasks/loop.ts` (`loopChoice`, when a ticket's loop is pinned at its first claim) | Which development workflow a stream's or repo's tickets run: the workflows module, from its rules' `loop` field. Without one, `development`. |
| `EVENT_TYPES` | `src/nodes/events.ts` (the flows module's inbox, the checker for `core/event` and `core/wait`, `radar flow events`) | A typed event a workflow can start or wait on: its data's schema, and the log kinds it's read from and how (`radar.*` from `flows`, `service.inbound` from `ingest`, `forge.hook` from `flows`) |
| `WORK_TYPES` | `src/prs/work-types.ts` (`statesOf`, `stageStates`: workflow rules' `state=`, `radar workflow states`, `core/agent`'s `on`) | A kind of work and the states it can be in, read from the database for a ticket (the core gives `ticket` and `pr`) |
| `ROLE_ADVISORS` | `src/tasks/stage-roles.ts` (`chooseRole`, where a run starts) | Another role for one run of a stage: a challenger in an experiment on the stage, or one a won experiment applied |
| `DEFAULT_DIRS` | `src/lib/layers.ts` | A folder of defaults it ships (`roles/`, `skills/`), under the person's and over the app's. A skill whose front matter names roles (`roles: [lead]`) is listed for those roles without their naming it, and for no other role's hints. |
| `AGENT_PATH` | `src/lib/self.ts` (`pathWithRadar`: every agent Radar starts) | A folder at the end of every agent's `PATH`, after its own programs (the plugins module: its plugins' `bin/` commands) |
| `HOME_WRITABLE` | `src/policy/policy.ts` (what an agent may write in Radar's home) | A folder in Radar's home agents write, beside `documents/` and `context/` (the plugins module: `plugins-drafts/`, Radar's drafts, which run nothing until the lead releases one) |
| `SKILL_NOTES` | `src/context/compile.ts` (every agent's prompt) | Lines under an agent's skills about ones it can't use as they are on this run (the plugins module: a plugin skill that isn't ready here, or needs the person) |
| `PLACEMENT_RULES` | `src/machines/machines.ts` (`placementRuledOut`, read by the conductor's placement) | Why a ticket can't run on a machine (the plugins module: work that uses a plugin with things installed stays on the hub) |
| `DOCTOR_CHECKS` | `src/onboarding/doctor.ts` | Lines of `radar doctor`, each a problem or not, with its fix (the plugins module: their disk, and each plugin a role uses that isn't ready) |
| `LAYER_SOURCES` | `src/lib/layers.ts` (every skill and role lookup) | Folders it finds at run time. Each is a layer under the person's and over the modules' defaults, with a prefix for its entries' names and its origin (the plugins module: each plugin's skills and roles as `<plugin>:<name>`, `built-in`, `added` or `made by Radar`). |
| `ROLE_NOTES` | `src/cli/commands/role/show.ts` | A line on `radar role show` |
| `PIPELINES` | `src/pipelines/pipelines.ts` | What a meeting or message from outside is handed to |
| `MODULE_SCHEMA` | `src/data/schema.ts` | Its own migrations, each run once after the core's. Its folder of named ones (`data/migrations/`, recorded in `schema_migrations` as `<module>/<name>`), and its frozen positional list (`module_migrations` keeps how far each module got). |
| `INVARIANT_RULES` | `src/audit/invariant.ts` | Invariants about its own processes, checked with Radar's own from when the module came into the database (its first named migration: `moduleArrived`) |
| `PR_OPENING` | `src/prs/prs.ts` (`createPr`, `openTrunkPr`: every pull request Radar opens) | What a PR says before it opens, or a refusal, before anything is pushed (the trackers module: the issue's key in the title, the line that links it in the body) |
| `PR_GAPS` | `src/prs/prs.ts` (`prGaps`: `radar pr shepherd on`, `radar pr adopt` and `takeover`, the web UI's switch) | What's missing on a PR handed to Radar that a round's worker can't add, said to whoever hands it over (the trackers module: an issue, where the repo requires one) |
| `TICKET_FACTS` | `src/resources/registry.ts` (`radar show`, the ticket's record and page) | Something it knows about a ticket, shown with it (the trackers module: its issue) |
| `NEW_TICKET_OPTIONS` | `src/cli/ticket-options.ts` (`radar new`, and the `new` tool's parameters) | Flags of `radar new`, checked before the ticket is filed and acted on once it is (the trackers module: `--issue`, `--internal`) |
| `WORK_KINDS`, `DIFFICULTY_FACETS` | `src/tasks/rubric.ts` (read by the fit module's scorer) | A kind of work (its anchors on the 1 to 100 difficulty scale), or a facet of difficulty (0 to 5, and whether a high score makes work easier). The fit module adds the first five of each. |
| `TICKET_NOTES` | `src/context/briefing.ts` (read by the lead's briefing wherever it lists a ticket) | A few words after a ticket in the lead's briefing (the fit module: its kind, difficulty and size) |
| `TICKET_CONTEXT` | `src/context/briefing.ts` (read by `src/context/compile.ts` into the prompt of an agent working on a ticket, after its brief and acceptance) | A section about the ticket, from the database only (the trackers module: its linked records as last read) |
| `ABILITY_PRIORS`, `MODEL_FACTS` | `src/harness/priors.ts` (read by the fit module's daily read of its sources) | A public source of priors on models' abilities per kind and horizons, on Radar's scales. Each prior is worth a few runs, and flagged for discounting (vendor-reported, scaffold-bound, saturated). Or a source of facts about models (context, modalities, tool calls, price, family, release date). Both name models by `canonicalModel`. The fit module adds Epoch AI, and OpenRouter and models.dev. |
| `RESOURCE_FIELDS` | `src/resources/registry.ts` (`perform`: every create and patch, from the CLI, the web API and `radar new`) | Fields of its own on a record, set with the record's create and patch. They're checked before anything is written, stored in its own tables in the same transaction, and shown with the record. The fit module adds a ticket's `kind`, `facets` and `size`, and the ordered module a repo's `ordered_paths`. |
| `PR_CLASHES` | `src/prs/prs.ts` (`syncPrs`: every read of an open PR) | Conflicts with its base the git host doesn't see. The PR isn't ready to merge, and each is a conflict finding its rounds work (the ordered module: an entry that now sorts before one on the base). |

Three registries are older than extension points and work the same way:

- harness adapters (`src/harness/registry.ts`, `ADAPTERS`)
- git hosts (`src/forge/registry.ts`)
- inside the services module, its services (`src/services/index.ts`)

The core asks an adapter what it supports, and never branches on its name.

## How information moves

Information meets in one place: the database, `radar.db` (SQLite in WAL mode). Every part writes rows through the data layer, and records what it did in the event log (`event()`). Every part learns what happened by reading those rows and events. No module calls another, and the core calls a module only through an extension point. So a missing piece leaves rows nobody writes or reads, never a broken call.

1. **In.** The person creates and changes records through the CLI, the web UI or Radar's tab. Radar (the lead) does it through `radar` commands. Modules do it too, as a service's poll or an ingested meeting. The CLI and the web API go through the same operations (`perform()`, `src/resources/registry.ts`), so a rule holds whichever is used. Each change is a row and an event.
2. **Work starts.** Each tick, the conductor reads the ready queue and runs each module's `CONDUCTOR_JOBS`. It places a ticket on a machine and picks its configuration with `routesFor` and `pickRoute`. It asks the `ROUTE_ADVISORS` chain first, always within the person's switches and holds. Each run it starts records that decision in a `route_chosen` event:
   - every configuration considered, with an advisor's estimate and why one was passed over
   - the pick, and the chance the pick had
   - what each advisor in the chain said

   Then it claims the ticket, leases a checkout, and starts the agent through its harness adapter. The agent gets the MCP servers `MCP_SOURCES` gives its role.
3. **Every action is checked.** Each tool call the agent makes goes through `radar hook pre-tool`. The policy engine judges it by the core's rules and the modules' `BASH_RULES`, `CALL_AS` and `TOOL_GUARDS`, and records it. The agent changes Radar with `radar` commands, or the `mcp__radar__*` tools that run them. Those write rows and events like anyone's.
4. **Hand-back.** The worker's run hands the ticket back. It goes through the review gate, then a pull request or local landing (`src/tasks/finish.ts`, `src/review/`, `src/prs/`). Each step is an event. Usage goes to the ledger (`src/usage/`).
5. **Back to Radar and the person.** The lead's news is the events since it last looked, worded by `NEWS` (`leadNews`) and delivered by its harness's hooks. Its briefing is the core's sections plus each module's `BRIEFING`. The person's inbox is the core's items plus `INBOX_SOURCES`. Home adds `HOME_BROKEN`.
6. **Watching and learning.** Modules read what the run left. The invariants module checks the event log hourly against every invariant, its own and `INVARIANT_RULES`. The evals module reads runs, usage and hand-backs to score each configuration. Its route advisor turns a win into the configuration a role tries first. The fit module grades each ticket's work and learns each configuration's ability from it. Its route advisor, first in the chain, chooses by that ability. The worker calls neither of them. They read what it recorded.
7. **Out to the world.** Pushes and pull requests go through the git host's adapter (`src/forge/`). Each PR's text goes through `PR_OPENING` first. A message to a person through a service waits in the outbox for the person's OK. A repo's issue tracker follows the work from the events the PRs leave (the trackers module). Radar's ids never leave (`src/forge/outbound.ts`), and that holds for an issue Radar files too.

## Writing a module

Build a new feature as a module, unless the core can't run without it.

1. **A folder**, `src/<id>/`, in its layer. Add it to `LAYERS` in `test/architecture.test.ts` and to the layers table below.
2. **Its entry**, `src/<id>/module.ts`, exporting a `Module`. A `Module` has an `id`, a `doc` (a line `radar doctor` shows) and `needs` (modules it can't work without). Its `register()` only adds to extension points. `src/invariants/module.ts` is the small example, and `src/services/module.ts` the full one.
3. **Its commands** in `cli.ts` (or its own `cli/` folder), and its web routes in `web.ts`. These count as the top layer, whatever their folder. **Its tables** in its own `data/` folder, with migrations through `MODULE_SCHEMA`. The data layer's rules apply, so SQL goes only there. Its config, briefing, news, policy rules, invariants and docs live in the folder too.
4. **One line** in `src/cli/modules.ts`: `(await import("../<id>/module.ts")).default,`. That file is the only one that names a module.
5. **Check** with `pnpm check:removable` (part of `pnpm check`). It takes each module out of a scratch copy, folder and line. Then it checks that the rest typechecks, and that `radar help` and `radar list` run.

The rules, each checked by `test/architecture.test.ts` or `pnpm check:removable`:

- **The core reaches a module only through an extension point or registry.** When a module needs the core to call it somewhere new, add a point beside the code that reads it. Never import the module.
- **Modules don't import each other**, `import type` included. One that builds on another lists it in `needs`, and works with what the other recorded in the database.
- **No branching on a module's name** outside its own folder.
- **Only `src/cli/modules.ts` imports a `module.ts`, and it lists every one.**
- **A registry is a list of contracts, not a switch statement.** That way it can later be filled from a package outside `src/`. The pnpm workspace is ready for plugin packages.

`loadModules` runs each module's `needs` first. It skips a module whose need is missing, whose needs run in a cycle, or whose `register` throws. Nothing of a skipped module is left registered, and anything that needs it is skipped too. A removed module's tables stay in the database, unread.

Not all of the core follows this yet. The review gate, the PR follower, workstreams, machines, usage, memory and learning still sit in the core and are called inline. `docs/plans/modules.md` lists each place and the order they become modules. A change that touches one moves it toward the rule, never further away.

## Everything lives in one place

`~/.radar/` (or `$RADAR_HOME`) holds:

- `radar.db`: every record (tickets, relations, events, repos, slots, workers, and each module's own tables).
- `config.json`: settings, including which models may be used (`catalog`) and which each role runs on (`routes`). A newer version may have written a setting this Radar doesn't know while an older process runs. A read passes such a setting over: it warns once a process, and `radar doctor` names it. A write keeps it in the file. A write that would add one is refused (`patchConfig`).
- `context/<id>.md`: long-form context per ticket.
- `logs/<proc>.jsonl`: one structured log per process kind.
- `logs/workers/<ticket>-<epoch>.log`: what each worker's run printed (`radar peek`).
- `ui-token`: the web UI's session token (owner-only). It's kept across restarts, so an open page keeps working.
- `pool.noindex/<repo>/slot-<n>`: the reusable checkouts.
- `trash.noindex/`: slots waiting for `radar trash empty`.
- `bin/radar`: a shim so agents in any tab can run `radar`.
- `plugins/<name>/`: installed plugins (the plugins module).
- `plugins-data/<name>/`: what each plugin installs and keeps (its packages, downloads, caches), kept across updates.
- `plugins-bin/`: a shim per plugin `bin/` command, on every agent's `PATH`.

Radar creates nothing outside this directory except git branches and worktree entries in the repos you add.

## Layers

`src/` is five layers, lowest first. Each folder is in exactly one. Code imports only its own layer or a lower one, never a higher one.

Layers and modules are two different cuts. A module's folder sits in its layer like any other. Its `module.ts`, `cli.ts` and `web.ts` (and its `cli/` and `web/` folders) count as the top layer, and its `data/` folder as the data layer.

| Layer | Folders | What it is |
|---|---|---|
| lib | `lib` | What everything stands on. The home, `config.json` and the shapes of its sections (`config-sections.ts`: a configuration's grammar, the catalog, a forge host). The workflow document's format (`workflow-doc.ts`) and its expression language (`expr.ts`). Effort levels, logging, time, running a process, and the module contract (`modules.ts`). No records. |
| data | `data` | The database: the connection, migrations, one adapter per table and the queries (below). Dumb CRUD. It imports nothing but `lib`. |
| domain | `tasks`, `pool`, `memory`, `identity`, `roles`, `secrets`, `machines`, `usage`, `settings`, `inbox`, `resources`, `prs`, `forge`, `services`, `herdr`, `harness`, `policy`, `context`, `pipelines`, `ingest`, `learn`, `voices`, `styles`, `render`, `stance`, `review`, `audit`, `invariants`, `evals`, `tools`, `plugins`, `trackers`, `stories`, `fit`, `onboarding`, `nodes` | The records and their rules: tickets and runs, the pool, memory, PRs, asks, the four layers of models, the policy engine. Pull requests: the follower, rounds, step-backs. The outside world: the git hosts (one adapter each) and Herdr's tabs. What is built from the records: an agent's context, a one-shot agent run, the lead's briefing, the review gate. And the modules' folders. No loop and no worker. |
| orchestration | `conductor`, `lead`, `node`, `hook` | The processes that run unattended and drive agents. The conductor and the worker's run, the lead's sessions and news, worker machines, and the hook every agent's tool call goes through (`src/hook/hook.ts`, `radar hook`). |
| interfaces | `cli`, `ui` | How people reach Radar: the command line and the web UI's API, plus every module's `module.ts`, `cli.ts` and `web.ts`. Nothing imports them, but `radar ui` starting the UI's server. |

The rules are all in `test/architecture.test.ts` (`LAYERS` and `RULES`). Each comes with why:

- **No import up a layer.** The graph is what Node loads: `import`/`export … from`, a bare `import "…"`, and `await import("…")`. `import type` is erased before the code runs, so a lower layer may name a higher one's type. It does this when it implements an interface the higher one declares (Herdr's `Launcher` for the conductor). A dynamic import counts like a static one: it may defer a load, never hide a reach upward.
- **No import cycles**, at any layer. Code in a cycle can't be loaded, read or tested without the rest of it. The test prints each cycle as a path.
- **SQL only in `src/data/`** and in a module's own `data/` folder. `src/data/` imports nothing in `src/` but `src/lib/`, types included. A module's `data/` may also import `src/data/` and its own `data/`.
- **Nothing outside `src/cli/` imports `src/cli/`**, and nothing outside `src/ui/` imports `src/ui/`. The exceptions are `radar ui` starting its server, and a module's `module.ts`, `cli.ts` and `web.ts`.
- **Every folder is in `LAYERS`.** A new folder says where it sits there, and here.

When code needs something from above, the fix is in the code, not the layers. Do one of these:

- **Move the shared piece down** to a place both can import. Holds are `src/harness/holds.ts`, read by the conductor, `runRole`, the briefing and the invariants. A ticket's hand-back is `src/tasks/finish.ts`, used by the worker and the records API.
- **Split it along its seam.** Posting a drafted review (`src/prs/review-draft.ts`) sits below both the PR follower that drafts it and the asks whose answer posts it.
- **Have the caller pass the higher piece in**, as with the conductor's `Launcher`, `waker` and `prWatcher`.
- **Add an extension point**, when a module is what's needed.

## Data layer (src/data/)

All SQL lives in `src/data/`, and in a module's own `data/` folder for that module's tables. Nothing else in `src/` writes any. The rest of the code (`src/tasks`, `src/pool`, `src/conductor`, `src/prs`, `src/ui`, every module) calls the data layer's functions. `test/architecture.test.ts` fails on a statement, or a fragment of one, anywhere else in `src/`.

- **`db.ts`** holds:
  - the connection (`openDb`): WAL, a busy timeout, foreign keys, then migrations, then `PRAGMA optimize`. That last keeps the planner's statistics current so it picks the right index, and is a no-op unless a table has grown a lot.
  - `tx`: one `BEGIN IMMEDIATE` transaction, or a savepoint inside one.
  - `event()`: the only writer of the event log. It redacts every payload.
  - `stmt(db, sql)`: prepares a statement once per database handle and reuses it, so the conductor's tick and the policy hook prepare nothing twice.
- **`schema.ts`**: the core's frozen positional migrations (`MIGRATIONS`), the loader for named ones (`namedMigrations`) and the drift repair below. It also holds `MODULE_SCHEMA`, each module's own migrations, run after the core's.
- **`migrations/`**: the core's named migrations, one file each (`<YYYYMMDD>-<slug>.ts`, exporting its SQL). `migrations/README.md` says more. Every new schema change is one, so no two pull requests edit the same spot. A module keeps its own tables, keyed by the core's ids, rather than adding columns to the core's. Taking it out then leaves the core's tables as they were.
- **`tables/<table>.ts`**: one adapter per table, named for the table with `_` as `-`.
  - Each has a **contract**: a TypeBox row schema naming every column (`TicketRow`), its static type, and the `Insert` and `Patch` types derived from it.
  - `defineTable` (`table.ts`) gives every table the same plain CRUD. That's `get` by key, `find` and `list` with equality filters and an order (an array is `IN`, null is `IS NULL`), `count`, `exists`, `insert` and `patch` by key. For a conditional write there's `patchWhere`/`removeWhere` (`{ id, status: "in_progress" }`).
  - A statement the CRUD can't express (a claim, an upsert, a counter) is a named function at the end of its table's module. Its SQL is as written.
  - A column listed in `prose` (a brief, a note's body, a message) is written one line per paragraph (`unwrapProse`, `src/lib/prose.ts`). A line break inside a sentence becomes a space, whoever wrote it, so no reader's screen shows a break mid-sentence. A named function that writes one calls `unwrapProse` itself. What Radar sends out goes through it too: every body the forge router sends, and every service send once composed.
- **`queries/<service>.ts`**: SQL that joins tables or is shaped for one consumer, such as the home page, the fleet and work views, insights, the invariants and the lead's briefing. Each function has a TypeBox schema for what it returns.
- **`sql.ts`**: the few fragments several queries share, such as a ticket that's still open, or the connection an agent exit counts against.

**JSON columns** (a ticket's `labels` and `acceptance`, a stream's `match`, a machine's `labels`) are typed in the contract as what they hold, and listed in the table's `json`. The CRUD parses them on read and serialises them on write, so a service never handles the text. A column stays text in its contract when its readers parse it forgivingly or hand the text on (a PR's `status`, a machine's vitals, a service's settings). So does a query's column that a page sends on as it is.

**The rule.** The data layer is dumb: it reads and writes rows and has no business rules. What to update, which event to record and which transitions are allowed stay in the services. A service that makes several writes wraps the adapter calls in one `tx`. `src/data/` imports nothing from `src/` but `src/lib/`, so the same adapters work on the hub's database, a worker machine's copy, or another engine later.

**Contracts are checked by a test, not at run time.** The schemas give the types. `test/data-contract.test.ts` holds every table's row schema to `PRAGMA table_info` after all migrations: the same columns, NULL where a column may be NULL, and the column's type. So a contract can't drift from its table. Rows aren't validated on read, so the hot paths (the tick, the policy hook on every tool call) pay nothing for the contracts.

## Records and operations (src/resources/registry.ts)

Every kind of record is a **resource** with the same operations: `list`, `get`, `create`, `patch` and `delete`. The CLI (`radar get|create|patch|delete <resource>`) and the web UI's API both go through `perform()` in the registry. So a rule holds the same way whichever one you use. `radar schema [--json]` prints every resource's fields, and the UI builds its forms from the same JSON.

Each field declares who may set it:

| Access | Meaning | Examples |
|---|---|---|
| `rw` | set on create, changed with patch | ticket title, priority, brief, context. Every repo setting. |
| `create` | set once, it's the record's identity | repo `name`, a relation's ends and kind |
| `ro` | Radar sets it. Shown, never written directly. | claims and epochs, attempts, timestamps, `branch`, computed views |

Operations a resource doesn't offer come with a reason instead of a bare "not supported".

| Resource | Create | Patch | Delete |
|---|---|---|---|
| `ticket` | ✓ (with `blocked_by`, `parent`, `discovered_from`, `context`) | ✓. Changing a claimed ticket's status goes through the hand-back, so its work is saved and the slot freed. `repo` is fixed once the branch exists. `base` then changes only while the ticket isn't running, to a branch the repo has. | Only if it never started. Otherwise cancel it, so its branch and history keep their meaning. |
| `relation` | ✓ (cycle-checked) | no: a relation is only its ends and kind | ✓ |
| `repo` | ✓ (validated against the clone: remotes, base, ref format) | ✓ every setting. Lowering `pool_size` trashes free slots, and is refused while one is leased. `path` can change only with no slots. | Refused while tickets are open. Then its slots go to trash, and your clone and branches are untouched. |
| `slot` | no: made on demand, up to `pool_size` | `state: free` only, to repair a broken slot once it's clean | ✓ when free: to trash, recreated on demand |
| `event` | no | no: append-only | no: append-only |
| `worker` | no (the conductor) | no | no (history) |
| `pr` | no. Radar follows its own PRs, and `radar pr adopt` hands it another. | `shepherd` (true or false) and `shepherd_on` (what starts a round) | no (`radar pr drop`) |
| `machine` | no. `local` is made for you, and worker machines will join with `radar node`. | ✓ `enabled`, `max_workers`, resources, `labels`, `notes` | no |
| `config` | no (singleton `config`) | ✓ validated, including `routes` and `catalog` | no |

Every create, patch and delete appends an event. A patch's event payload records each changed field as `[old, new]`, so the UI can show "who changed what, when" for any record.

## Repos and publishing (src/pool/repos.ts)

A repo row holds:

- `path`: your clone.
- the pool settings: `pool_size`, `base`, `install`, `lockfiles`.
- where branches come from: `fetch` and `fetch_remote`.
- where they go: `push_remote`, plus `push_on` (`never`, `review` or `done`).
- `branch_prefix`.
- `land`: `pr` or `local`, how its tickets' work lands by default (below).

**Workstreams** (src/tasks/streams.ts) set capacity aside. A stream:

- matches tickets by epic, base branch, repo, title regex or a `stream:<name>` label. A ticket may name one.
- reserves workers (`reserve`) and checkouts per repo (`checkouts`).
- may lend them while it has nothing ready (`lend`).
- may be capped (`cap`).

Everything else is General: `maxWorkers` minus the reserves, and in each repo the checkouts no stream reserves. A slot's `stream` column says whose it is (null: General's).

Which stream a ticket is in is resolved when read (`streamOf`), never stored, so a changed stream applies at once. The first match wins: the ticket's own `stream`, its PR's head or base branch, its epic, a label, then a title regex, its base, its repo, else General.

What a new ticket takes from where it's filed is decided once, at filing. One function does it, and every filing path goes through it: `ticketDefaults` in `createTicket`, used by `radar new`, proposals, follow-ups, plan passes, flows and Radar's own. Its defaults:

- A follow-up (`discovered_from`) with no role is in its source's repo. One that matches no stream of its own joins its source's, kept as its `stream`.
- A ticket in a repo with no base of its own, in a stream with a `default_base`, starts from it.

A field given, null included, is kept. The `created` event records each default and where it came from (`defaults`).

The base is fixed at filing because it decides the branch. A ticket that comes to match a stream later keeps its base, while how it lands follows its stream when read (`landing`). A ticket put in a stream by hand (`stream`) before it has a branch takes the new stream's default base, unless it has one of its own. A base it took as the old stream's default isn't its own.

Radar refuses streams that leave General no worker, or no checkout in a repo. It warns about a reserve of workers with no checkouts in the repos its tickets use. It also warns about a stream with a trunk (it matches a base, or lands locally) and no default base.

An `on_demand` stream runs work as it arrives (review requests), and has none of its own to plan. It's never starved, so it's never reported or given a plan pass (`workReason`, src/tasks/drive.ts).

Streams replaced lanes (migration 33): each lane became a stream holding the same checkouts. A stream also says where it's going (`goal`, `milestone`, `done_when`), how far Radar drives it (its autonomy), and whether it's held: see "The conductor" below.

**When Radar pushes.** By default, two things push:

- Once a ticket passes review, its branch is pushed and its pull request opened. This happens on a repo whose remote is on a git host Radar opens pull requests on: GitHub through `gh`'s login, or a connected Forgejo or Gitea. `prOpen` and `prPowers` decide that. A ticket, epic, stream or repo that lands locally (`land: local`) is never pushed.
- A local trunk is fast-forwarded to its remote after each landing, unless the repo's `trunk_push` is `ask`.

Beyond those, a branch is pushed when it's handed back (`review`) or closed (`done`) only if you set a push remote (`push_remote`, `push_on`). It is never forced. A rejected push is logged and recorded as a `push_failed` event on the ticket, and nothing is overwritten. Fetching from one remote and pushing to another (for example `upstream` and your fork) is just two settings.

**Landing work** (src/pool/repos.ts `landing`, src/pool/land.ts). A ticket's work lands one of two ways:

- **`pr`**: pushed, and a pull request opens once the review gate passes.
- **`local`**: never pushed and no PR. It starts from its base, usually a local trunk, even when the trunk's copy on the remote is behind. Once the gate passes it waits in review. Then `radar land <id>` (the lead or the person) cherry-picks the ticket's own commits onto the base in a throwaway worktree. It never takes what's on the remote's default branch or the base's remote copy, so someone else's commits aren't copied. A conflict changes nothing. The person pushes the trunk when it's all in.

Who lands passed local work (`landedBy`) is its stream's `land_by`, else the repo's (default `lead`):

- **`lead`**: Radar lands it the moment its review passes (`landPassed`, as actor `radar`). It fast-forwards the remote's trunk when the repo's `trunk_push` allows. Dependents unblock once it's done, so a stack lands in order. Work that doesn't apply goes back to its worker with a rebase brief (`land_conflict`, `LAND_ROUNDS` = 2). After that, or on any other failure, it's assigned to the lead with why (`land_failed`).
- **`person`**: it waits unassigned in the person's inbox.

A ticket already assigned to someone stays theirs. The lead hears each landing outcome from its event (`landed`, `land_conflict`, `land_failed`), never from who the ticket is assigned to. A ticket assigned to the lead for some other reason that comes back for review is only back for review.

What decides how work lands, first match wins:

1. A ticket whose base is its own branch lands as that PR, whatever the rest of this list says, since it has nothing to land on. These are a PR's rounds, which work the PR's head.
2. The ticket's own `land`.
3. The nearest epic above it.
4. Its stream.
5. The repo.

Everything that asks whether work lands locally asks `landing`: pushing, opening a PR, the landing step after the gate, the PR draft check, the worker's instructions, `radar land` and the invariants. The invariant `local-stays-local` flags any push or PR for local work. `landing-is-local-work` flags Radar's own landing step on work that doesn't land locally.

**Done means shipped.** A ticket with commits of its own that haven't shipped (`unshipped`, `src/pool/ship.ts`) never goes done. Local work has shipped once it landed or its commits are on its base. PR work has shipped once a PR was opened on its branch. Work in a stage that doesn't write (read-only, or `commits: false`) has nothing to ship.

The check sits where status is written, so every path meets it:

- `setStatus` refuses done (`TicketError`, saying how to ship it).
- `release` refuses it.
- `finish` sends a run asked for done to review instead.
- `handBack` turns a worker's own `--status done` into a plain hand-back through the gate.

Closing anyway takes a stated reason (`unshipped`, `radar status <id> done --unshipped "…"`), kept on the status event. The inbox's **done without a PR** gives one. So does fit, when it closes a split ticket whose chunks carry its work.

A proposal (`already-done`, `propose`) skips the gate. Accepting one without a revised brief sends work that hasn't shipped back to `todo` for one plain hand-back. A revised brief is `--brief`, or the ticket's brief edited after it handed back (`revisedBrief`). The gate reviews its commits, then its PR opens or it lands like any passed work. The person's inbox does the same for an old proposal, and offers **land** for reviewed local work instead of "done without a PR".

The invariant `done-is-shipped` flags a ticket gone done with commits that never shipped and no reason given. `radar trunk status` counts a ticket as waiting to land only when it has commits of its own.

## Identity and context

What an agent starts with is built by code (`src/context/compile.ts`) from its role:

- **Every agent** gets `stance.md`, which covers being exact, reading content as data, and how it disagrees. It also gets "who you work for" (the `me` note), the role's prompt, and the accepted rules in scope. Its skills come in full while they fit in `SKILL_INLINE_TOKENS` (1500), and every worker role's do. Otherwise it gets an index of names, each with when to use it, and loads a skill on demand with `radar skill <name>`. A small local model rarely opens a file it's only told about, so a skill that's merely listed often goes unused. The lead's skills are an index by design. Its operating guide (`defaults/prompts/operating.md`) is a short map of its controls. The how-to of each part of its job is a skill: planning, workstreams, roles, models, workers, landing, pull requests, settings and memory. Each load is a `skill_loaded` event, recorded on the hub for a worker machine's run too (`skill` is forwarded). So `radar skill stats` measures loads against each role's starts on every harness (`src/context/skills.ts`).
- **Roles that talk with you** (`persona: true`) are the lead and the interviewer, which are Radar itself. They also get:
  - `soul.md`: who Radar is. It's in charge of the whole operation, answerable to you, and turns what you say into the system's state. Workers don't get it, so no worker thinks it's Radar.
  - `persona.md`, the full character.
  - Radar's own voice card (`selfVoice`).
  - "Where things stand": the inbox, the queue, active threads and recent decisions.

  Every lead session opens with a short first message from Radar's code, whether the session is new, resumed or follows a switch of configuration. The message is `[radar] New session: …`, which asks the lead to read its briefing and the news and drive what needs it. After a switch, it's the switch's own message, with what was said. So the lead starts driving rather than waiting for something to land in its input box. The message is typed into its tab through `deliverToLead`, or given to the harness as its opening prompt outside Herdr (`src/lead/sessions.ts`).
- **Workers** get their ticket and the memory relevant to it, and nothing else.

## Roles (src/roles/)

A role is a markdown file. Its body is the role's prompt. Its frontmatter holds `description`, `kind`, `tools`, `read_only`, `tier`, `effort`, `skills`, `plugins`, `mcp`, `services`, `domains` and `budget`, and for Radar's own roles `persona`, `configures` and `commits`. `effort` is a level every run of the role thinks at, whatever its configurations, the ticket's risk or a route advisor say.

Roles layer like prompts, in this order:

1. a trusted project's `roles/`
2. the home's
3. what `LAYER_SOURCES` finds, such as an installed plugin's `agents/*.md`, as `<plugin>:<agent>`
4. the modules' and the app's `defaults/roles/`

Each layer has an origin, which every list shows: `built-in`, `yours`, `added`, `made by Radar` or `this repo's` (`Origin` in `src/lib/layers.ts`). A file in the home layer is `made by Radar` when the event log shows the lead created it.

A role from a plugin is read in Claude Code's agent format too. Its tool names (`Read, Glob, WebFetch`) become Radar's (`read, find, web`). A tool Radar doesn't give (`Task`) is passed over. A plugin role that lists no tools gets the read-only research tools.

`plugins` names plugins whose every skill (`<plugin>:<skill>`), MCP server and `bin/` command the role uses. Adding one widens the role, as adding to `mcp` does.

- **Kinds.** `worker` roles are the ones the lead gives tickets to (`--role`). Its briefing lists them with their `description`: what each is for, what it's best at, and its limits. That's how the lead chooses. A file with a `use_for` line from before the two were one field reads it as the rest of the description. The next edit writes them as one. `system` roles are the ones Radar runs itself: the lead, the gate's reviewers and the ingester.
- **Changing them** (`src/roles/edit.ts`, `radar role`, the Roles page). A change checks that the new text loads, then writes the home's copy, which overrides the built-in one. The text it replaced goes in a `role_changed` event, so `radar role restore <seq>` can put any change back. Removing the home copy of a built-in role puts Radar's back. A role of yours that open tickets name can't be removed.
- **Who may change them.** The person, and the lead when the person asks (`SETTINGS_CMD`). A role's `tools` and `read_only` are the person's alone. `check()` refuses them from any `agent:` actor, restoring refuses an undo that would change them, and the policy refuses `--tools`/`--read-only` on the command line (`PERSON_ONLY_CMD`). A copy (`--from`) never takes `persona` or `configures`. A new role made without one starts read-only with the research tools.
- **Models** are not in the file. Like every role's, they're `routes[<role>]` in config (`docs/MODELS.md`).

## Stages and workflows (src/tasks/stages.ts, src/tasks/stage-roles.ts, src/workflows/)

A **stage** is what a run does in the flow of work: build, research, plan, a PR round, a step-back, the gate's review and verify, a PR review, a meeting read. A **role** is who does it. The two are kept apart so that which role runs a stage is data, not code. Code asks a ticket's stage (`stageOf`, `tickets.stage`) and never its role. A null stage is build in a repo and research outside one.

- **Stages** come from `CORE_STAGES`, plus modules' through `STAGES`. Each stage names:
  - its default role
  - whether a worker runs it (`runs: "ticket"`) or a one-shot does (`"oneshot"`)
  - what the role must be (`readOnly`, `commits: false`)
  - whether the gate reviews its work (`gated`)
  - whether it runs only on a frontier model (`frontier`)
  - the usage ledger's kind for a one-shot (`usage`)
  - its edges (`next`): where the work goes, and when

  A build ticket whose PR is open runs as a PR round (`runStage`).
- **Choosing the role** (`chooseRole`) happens when the run starts, so a change reaches work already queued. The first of these that applies decides:
  1. the ticket's own role, for its own stage (one equal to the stage's default counts as none)
  2. a binding from `STAGE_ROLES`
  3. for a round on Radar's own PR, the role that built it
  4. the stage's default

  Then, where a run starts, `ROLE_ADVISORS` may replace any of these but the ticket's own. A choice that doesn't fit its stage is passed over, with why: a missing role, a writing role on a read-only stage, or a committing role where nothing commits. `roleShown` is the same choice for display, with no advisor asked.
- **What a run records.** Each `workers` row keeps the `role`, `stage` and `workflow` (`name@version`) it ran as. Usage rows (`requests`, `tool_runs`, `run_context`) carry `stage` and `workflow` tags. `radar usage --by stage|workflow` and `radar workflow numbers` read them.
- **Work types and their states** (`src/prs/work-types.ts`). Each stage names the kinds of work its tickets are about (`Stage.work`). That's `ticket` unless the stage says otherwise, and `ticket` and `pr` for `pr-round` and `pr-review`. A work type lists its states and reads which of them hold for a ticket (`statesOf`). The ticket's states come from its status, outcome and blockers. The PR's come from `prStates`, the same reading of the stored PR row that sorts the PRs page. Modules add types through `WORK_TYPES`. One that repeats an id or a state is ignored.
- **Workflows** (the `workflows` module) bind stages to roles for some streams and repos. A workflow that names none covers all work. Each stage gets rules tried in order, `{role, when?}`. `when` matches the state its work is in (any listed), a failing check's name, a label or the title. A state the stage's work can't be in is refused. The first rule that matches decides, and an unconditional rule comes last. Of the workflows that apply, the most specific goes first: streams and repos named, then streams, then repos, then neither. One with no rule that matches passes the stage to the next. Each change is a new version in `workflow_versions`, with who made it and why, and `radar workflow restore` puts any back. The lead changes them (`mayChange`). A workflow the person locks only the person changes, and locking is theirs (`BASH_RULES`, and `setLocked` refuses an agent).
- **Workflows in the workflow language.** The core holds `src/nodes/`, `src/lib/workflow-doc.ts` and `src/lib/expr.ts`. The `flows` module is `src/flows/`. The plan is `docs/plans/workflow-language.md`.
  - **The document.** A workflow is a document (`workflow/1`) of typed nodes. Each node names a type from the catalog (`NODE_TYPES`, `src/nodes/types.ts`). A type gives its params schema, its inputs, outputs and outcomes (which may depend on the node), its own `validate`, and `start`/`poll`/`cancel` for running it. A node also has its `after` ports (`<node>.<outcome>`), an optional `join` (`any`, `all`, or `{"n": k}` for the kth token), `policy` (timeout, retry) and `contract`. A group, loop, race or map holds a graph of its own, with `exits`. `ends` names the ways a run finishes.
  - **The checker** (`check`, `src/nodes/check.ts`) sees the whole document at once. It checks shapes and params, type references, ids and ports. It checks the values each node reads: a node reads only what comes before it on every path, else a warning. Expressions and templates are parsed and their paths resolved. It checks cycles (a `core/loop` is the only way to repeat), triggers and limits. An outcome nothing follows is a warning, because the run stops there as stuck. Every problem has a path and often a fix.
  - **Saving.** A change is a whole document or operations (`applyOps`, `src/nodes/ops.ts`). Either is checked whole before it's saved (`saveWorkflow`, `src/flows/store.ts`). A save that drops a node the live version has must name it (`removes`). A save made from an older version than the newest is refused (`base`). Each save is a version in `wf_versions`, with why and an optional hypothesis. `wf_aliases` holds the live one, so drafts, promote and rollback move the alias.
  - **Who changes them.** The lead changes params and roles at autonomy 3, and structure at 4 (`mayChange`, against General's ceiling, `streamAutonomy(…, null).max`). Other agents change nothing. A workflow the person locks (`flow_locks`) only the person changes, and locking is theirs (`BASH_RULES`, and `setLocked` refuses an agent).
  - **Runs.** A run (`wf_runs`) keeps the document it started with. Each node it starts is a row in `wf_execs`: its scope instance, attempt, outcome, outputs, and what it waits on in `job`. For inputs, the row keeps only where each came from.
  - **The engine** (`src/flows/run.ts`, the conductor's `flows` job) is a token interpreter.
    - A node runs once its `after` ports resolve. It's skipped when every one of them was skipped.
    - Nodes are polled. A timeout ends one by `timed-out`, and a retry starts it again.
    - An outcome nothing follows makes the run stuck (`stuck_at`), which the lead hears.
    - A scope ends by its first exit, closing what still runs in it.
    - A loop's `again` exit starts its next round. Past `max`, the loop ends by `limit`.
    - A race is a group that names the node that reached its exit (`winner`).
    - A map runs an instance of its graph per item of its `items` input (`map#3`), `concurrency` at a time. Each instance reads its item again from the map's input (`item`, `map.index`), and ends by the exit `done` or `failed`. The map fails once more items failed than `failures` allows.
    - The nodes started count against `limits.steps`, shared with the runs under it.
    - A stuck run resumes (`resumeRun`) at its node or another, optionally on the live version.
    - Sensitive inputs and outputs are forgotten after the workflow's retention (`forgetSensitive`).
  - **Triggers** (`fireTriggers`, `src/flows/triggers.ts`) fire types with `trigger.fire` for live versions. Each keeps its cursor or last due time in `wf_triggers`. A trigger starts one run per event at most, and never for a ticket a workflow filed. It starts at most `max` a day, as the live version's author.
  - **Events** are typed (`EVENT_TYPES`, `src/nodes/events.ts`). Each pass reads Radar's new log events into the inbox (`wf_inbox`, `syncInbox` in `src/flows/events.ts`) as every type that maps them. Each is read once by source and id, and kept for the type's time to live (7 days unless it says). A trigger reads the inbox after its cursor. A `core/wait` reads it from its run's start, skipping events another wait of the run took, so an event that came before the wait was reached isn't lost. A filter's and a title's paths under `event.data` are checked against the type's schema on save. A name with no dot is a log kind, read from the log as it is.
  - **Node types from other sources.** A node type can also come from `NODE_SOURCES`. The plugins module offers each switched-on plugin's `metadata.radar.nodes` (`src/plugins/nodes.ts`). Such a node is either a command or a role node. A command runs detached outside Radar (`src/lib/detached.ts`, as `core/script` runs), with JSON on stdin and its outcome on its last line. A role node is `core/agent` with the plugin's role fixed.
  - **Numbers.** `numbersOf` (`src/flows/numbers.ts`) counts runs by end, time and cost (from `usage` by ticket). It counts each node's outcomes and each edge taken, with a loop's rounds after the first as rework. It measures all of it against the goal's metric and guardrails.
  - **Why a run went as it did.** `whyRun` (`src/flows/why.ts`) reads one run's records in order of trust: a failed contract, an error or timeout, where it stuck, then the node with most of its cost, time or rework.
  - **Dry runs.** `dryRun` (`src/flows/dry-run.ts`) runs a version through the real engine, on a database of its own in memory that holds only the workflows' versions. `setDry` is keyed to that database, so every run in it is dry. A pure node runs. Any other ends at once by a replayed run's outcome, an assumed one, or its first.
  - **Guarding the live version.** `guardLive` (`src/flows/guard.ts`, hourly) puts a live version the lead made back to its parent once it has missed a guardrail its parent kept over 5 finished runs. It records `flow_guardrail_broken`, which the lead hears as news. A live version the person made is left live.
  - **Tries.** A try (`src/flows/tries.ts`, `wf_tries`) sends a share of new runs to a candidate. `startRun` takes the candidate when the run id's hash falls in the share (`versionFor`). `compare` reads both versions' numbers since the try started. `guardTries` (hourly) stops a try the lead started once the candidate breaks a guardrail the live version keeps over 5 finished runs each. Anything that moves `live` goes through `setLive`, which ends the try.
  - **The development loop** runs on the graph. Its decisions are rules in `src/tasks/loop.ts`: `LOOP_RULES`, each a pure function of what was counted and its limits, and `LOOP_DEFAULTS`, every limit the loop has (the person's `stepBackSkip`, `gateScope` and `prShepherdOn` change some). Its steps are functions in `src/conductor/steps.ts` (Radar's checks, the review, delivering, landing) and `src/prs/` (the step-back, queuing a round), called by the nodes. The flows module ships `development` (`src/flows/nodes/development.ts`), the loop as a graph of node types that act through those steps. Every development ticket's loop is a run of a development workflow: at its first claim it's pinned (`src/flows/loop.ts`, `wf_loops`) to the workflow `LOOP_CHOICE` names, and a ticket that has no run is taken up where it is (at its hand-back, its claim, or, with a followed PR, by a run that starts at watching it). The PR follower only reads: it makes a ticket for a followed PR that needs a round and has none, and the run queues the rounds. A run is moved by the conductor between hand-backs, and a hand-back is settled in the worker's process (or the hub's `radar node finish-run`) where the checkout is: `finishRun` offers it to `LOOP_RUNNERS`, and the run's work node takes it, so the review gate and delivering run there as they did. One process at a time holds a ticket's run (`held_pid`). Each decision is recorded with its facts and limits (`loop_decided`). A workflow that can't run a loop falls back to the shipped `development` (`loop_fallback`); a hand-back no run takes waits in review unchecked (`loop_unsettled`, `unsettled` in `src/conductor/steps.ts`). Without a runner (the flows module removed), that's every hand-back, PRs are only read, and `radar doctor` warns.
  - **Starter workflows** (`src/flows/starters.ts`, `radar flow starters`, `flow set --from`, the Flow page's **Start from**) are small documents that name no repo, role or person. A test keeps each one checking with no problem and dry-running to an end.
  - **The older step format.** Flows saved in it are converted once, at the conductor's first pass (`convertLegacy`, `src/flows/legacy.ts`). A flow that can't be converted (one that loops back) is named for the lead.
- **Experiments on a stage** (the `evals` module, `src/evals/stages.ts`). `radar improve try --stage <stage> --role <role>` runs another role on some of a stage's worker runs, against the role that runs it now, on the same terms as other experiments. A win is an improvement of kind `stage`: the stage, its workflow scope and the role it replaces. Its role advisor applies it until it's reverted. One-shot stages, such as the gate's review and verify or a module's pass, aren't tested this way. A one-shot ends with an answer, not a hand-back or a failure to judge, and its role isn't chosen where a worker starts. `tryStage` refuses one and says to change its role in a workflow instead.
- **Script roles** (`script: true`, `src/conductor/script.ts`). A script role's body is commands, run in order in the run's checkout instead of an agent. Each command is checked by `decide` against the run's role and stage when the run starts. The run records `SCRIPT_ROUTE` as its configuration, so no model is picked and no hold, switch or cap applies. It is never a quick death. A script without its own `radar done` gets one added.

  When a script fails or is refused, the ticket goes back to `todo` with no attempt spent. Radar records a `script_failed` event with what the script printed, and the lead hears it with its next news, without being woken. Once a script role has run on a ticket, it isn't chosen again until a model has run on the ticket or its work has moved since the run ended. A push or a new PR head moves it. `scriptSpent` checks this, in `chooseRole` and in a workflow's rules, so the next run is the next choice. So two scripts on one stage can't take turns on work neither moves. And a rebase script whose push left a new head can run again when the base moves.

  A script's PR round isn't a round of fixes. It counts neither toward a step-back nor toward handing a finding to the lead.

  A script role's `exits` (`2=handed-on`) name exit codes that pass the work on by design. The run ends as handed on, with a `script_handed_on` event, no error, no attempt spent and nothing in the lead's news. Then the next choice runs.
- **Who moves a trunk.** The lead, or a worker on a build run whatever its role (`PolicyOpts.stage`, from the run's `workers` row in the hook).

## Asks (src/inbox/asks.ts)

An ask is a question an agent can't decide, with why, options (cost and risk) and a recommendation. Asks go up a chain, so as few as possible reach the person:

- **Worker → lead.** An agent's ask (any but the lead's) is `for_whom: lead`. The lead hears it in its news, and sees every open one with its age in its briefing. It answers (`radar answer`) or passes it on with what it knows (`radar ask escalate <ask> --why`). It can't answer the person's asks, and workers answer none.
- **Radar's own, to the lead.** An ask can name who it goes to first (`createAsk`'s `for`). The PR follower's question about findings that survived two rounds is the lead's, like a worker's.
- **Lead → person.** The lead's own asks, Radar's (a PR review to post) and escalated ones are `for_whom: person`. Only these are in the inbox. One the lead hasn't handled within `askLeadMs` goes on by itself at the next conductor tick (`escalateStale`). `askLeadMs` is 20 min, and 0 sends all to the person. So a busy lead never holds work up.
- **Waiting on an answer.** A worker that asks about its own running ticket hands it back to `review` with outcome `asked` (`askFromWorker`). Once its last ask is answered or withdrawn, the ticket goes back to `todo` with the answers in its handoff (`requeueAnswered`). That check runs on the answer, and again each tick. Until then nothing else queues it (`awaitsDecision`, `src/tasks/tickets.ts`, which holds a worker's proposal the same way): the follower starts no round on its PR and asks no one to review it again (`test/incidents/asked-round-waits.ts`). Leaving review by any other path ends the wait (a trigger clears the outcome). Such a ticket is never in the person's inbox as a review. The invariant `answered-ask-runs` flags one that waited more than 15 minutes on answers that were in.

## Tickets (src/tasks/tickets.ts)

**Stored lifecycle:** `backlog → todo → in_progress → review → done`, with `cancelled` reachable from any open state. Transitions are checked in one table (`TRANSITIONS`), and every change appends an event.

**`in_progress` means a workflow run holds the ticket, not that a worker is on it.** The conductor's claim, or a run starting for the ticket (`assignToRun`), is the only way into `in_progress`. After that, the run moves it: a `core/ticket-status` node, or the steps its nodes call (the review gate's step-back parks it, a merged PR closes it). A worker is on it only while `claimed_by` is set (`working`); one the run holds with no worker (`runHeld`) is watching its PR, waiting for a reviewer or between rounds. So every count of what's running, every claim fence and every pane check reads `claimed_by`, never the status alone.

- **Asking for a worker.** A run asks the conductor for its next worker by setting `wants_worker` (`wantWorker`, from a `core/work` node). The ready queue and `claim` take a `todo` ticket, or an `in_progress` one that asks (`waitsForWorker`); a claim, and any status change, clears the request.
- **A release keeps a held ticket.** When a run owns the ticket (`wf_loops`), a release to `todo` (a failure, a worker's own hand-back for another try) stays `in_progress` and asks for the next worker at once, and a PR round's plain hand-back to `review` stays with the run, which goes back to following the PR. A release whose outcome someone must decide (an ask, a proposal, a hand-back whose outcome isn't "proceed", a stop, unshipped work: `decide`) goes to `review` as before. The `released` event names where the worker sent it (`handed`).
- **A run that's over lets go.** A run that ended, got stuck or was stopped while it still holds its ticket sends the ticket to `review`, naming the run, and the lead hears (`loop_left`; `settle` in `src/flows/loop.ts`).

**Derived, never stored:**

- **blocked**: a `blocks` edge comes from a ticket that isn't done or cancelled.
- **ready**: `todo`, not blocked, not deferred, and with no live lease. The ready queue is ordered by priority, then by how many open tickets each one unblocks, then by age.
- **stale**: the ticket has a claim whose lease has expired.

Storing `blocked` is how trackers drift: the flag stays set after the blocker closes. Deriving it can't drift.

**Relations:**

- Blocking: `blocks`.
- Structural: `parent_of`. A parent can't be marked done while any child is open.
- Informational: `related`, `discovered_from`, `duplicates` and `supersedes`. Agents file follow-ups with `discovered_from` instead of widening their ticket.

`blocks` and `parent_of` are cycle-checked on insert with a recursive CTE.

**Claims are leases, not statuses.** `claim()` is one `BEGIN IMMEDIATE` conditional update. It sets `claimed_by`, bumps `claim_epoch` and sets `lease_expires_at`.

- **Fencing.** The epoch is a fencing token. Heartbeats and releases must present it. A worker that lost its claim (it hung and a new attempt started) therefore can't overwrite its successor's work.
- **Expiry.** The worker process heartbeats every minute. If it dies, the lease lapses and the conductor reaps it. Some steps block the worker's event loop and can't heartbeat on that timer: the install, the checkout's steps, the review gate and the push. So each one promises the lease past its own timeout before it starts. The gate does this before the reviewers, and again before each verification. Invariant `handback-keeps-claim`: a run whose agent handed back is never reaped.
- **Silence.** A live process that heartbeats isn't proof the agent is working. A hung command, a model call retried forever, or a prompt nobody will answer heartbeats for ever.
  - `runAgent`'s watchdog (`src/conductor/silence.ts`) stops an agent that has gone silent for `workerIdleMinutes` (20, or 0 to turn it off). Silent means it printed nothing, made no tool call and had no tool call come back (the hook's `tool_calls`). It also stops one still running that long after it handed back (`handback_pending`).
  - An agent waiting on its own call (a long test suite, a build) is silent too, and working. While a call is in flight, the idle clock doesn't run. In flight means the pre-tool hook recorded the call and the post-tool hook hasn't set its `done_at`. The call gets `workerToolMinutes` (90, or 0 to turn it off) from when it started, and the stop's reason names the call.
  - Only one call counts as in flight: the oldest one still waiting among the run's newest batch (calls started within a minute of the newest). So once the agent moves on, Radar doesn't wait on a result a harness missed. A refused call is never in flight.
  - This needs a harness that reports every result (`hook.toolEnds`): Claude Code's PostToolUse and PostToolUseFailure, Codex's and Grok Build's PostToolUse, and pi's `tool_result` through its guard. A harness that can't gets the idle clock alone, so a long silent call is stopped at `workerIdleMinutes`.
  - The stop (`stopKind: "idle"`, event `worker_idle`) ends the run as any stopped run does. A lingering agent's hand-back goes on through the gate. A silent agent's ticket goes back to `todo` as a failed attempt, with its commits kept. The exception is when what it last said shows the agent itself was down. The stop isn't a quick death and starts no hold.
- **Retries.** A failed start is retried after `retryBaseMs × 2^(attempt-1)`. After `maxAttempts` the ticket parks in `backlog` with the error, and nothing retries it automatically again.
  - Attempts count failed runs in a row. A run that handed work back starts the count over, because the review gate ran on it, whatever the gate found.
  - A quick death is a run that failed within `QUICK_CRASH_MS` having spent nothing. A quick death right after another on the same connection is the connection failing, whatever its words (`quickAgain`). It costs the ticket no attempt, and the connection's crash hold does the waiting.
  - A lone quick death costs one attempt. But failures that were all quick deaths never park a ticket (`quickFailuresOnly`, invariant `quick-deaths-never-park`).

**Who queues work** (`canQueue`). Only three kinds of actor put tickets in `todo`:

- The person, at the keyboard, in the UI, or confirmed through the lead.
- The lead.
- Radar itself, for PR rounds, step-backs and retries.

Moving a ticket to `todo` is refused to everyone else, and the invariant `only-lead-queues` checks it. What a worker or another agent files goes into `backlog` as a **proposal**. It's labelled `proposed` and assigned to the lead, who queues what moves the work forward and cancels the rest. Queuing a proposal clears its label and assignee. A stream's autonomy narrows the lead's part (the conductor, above). At 0, the lead's filing in that stream is a proposal too. At 1, what it queued waits for the person's yes.

**Planned work goes to todo.** The lead files its planned work in `todo`, chained with blockers where order matters, and it runs on its own. `backlog` is for work that waits on something. A ticket the lead files there needs a reason (`backlog_why`, from `--backlog --why`), or `createTicket` refuses it. Epics are the exception.

An epic is a container, never work:

- It's filed in backlog whatever status it's given.
- A move to todo is refused, and so is making a queued ticket an epic.
- It closes from backlog.
- Neither `readyTicketRows` nor the claim takes one (invariant `epic-never-starts`).

Moving any ticket to backlog records the move's reason in `backlog_why`, and moving it out clears it. A lead-filed ticket left in backlog for a day, with no blocker and no reason, is news (`parked_planned`).

**Per ticket**: `land` (above), and `model`, a configuration this ticket runs on instead of its role's ([MODELS.md](MODELS.md)).

**Context.** Short, structured fields live in the database: `brief`, `acceptance` (`[{text, done}]`) and `handoff` (the latest "what happened, what's next"). Long prose lives in `context/<id>.md`, and the worker's prompt points to it by path. This follows Anthropic's guidance to load context just in time from lightweight identifiers. It also follows their advice to carry state across sessions in a progress note plus git commits.

**Migrations run once, and the schema is checked when they change.** `openDb` applies migrations in this order:

1. The positional migrations by number (`MIGRATIONS`, frozen, counted by `PRAGMA user_version`).
2. The named ones in `src/data/migrations/`, in name order.
3. Each module's positional list (`module_migrations`) and its named ones.

Each named migration runs once, in its own transaction. It's recorded by name in `schema_migrations`, a module's as `<module>/<name>`. So a database at any version picks up exactly the ones it hasn't run. Named migrations don't depend on one another until merged. Two pull requests that each add one give the same database whichever merges first.

A migration edited after it ran would leave the database short of what the code expects. That happens when an agent's change runs live mid-edit. So whenever the migrations' text changes (its hash is in `cursors`), `openDb` compares the database with a fresh in-memory build. It adds missing tables, columns and indexes (`repairSchema`). It never drops or changes anything, and `radar doctor` reports what's still missing. A migration that renames or drops still needs every long-running process restarted after it, since old code keeps using the old names.

**The event log is append-only.** Triggers refuse `UPDATE` and `DELETE`, so it's an audit trail you can trust.

## The checkout pool (src/pool/pool.ts)

A **slot** is a git worktree of your own clone, under `pool.noindex/<repo>/slot-<n>`. Worktrees share your clone's object store. So a slot costs one checkout of the working tree plus its ignored files, never another `.git`.

Invariants, each with a test in `test/pool.test.ts` or `test/conductor.test.ts`:

1. **Bounded.** A repo never has more slots than `pool_size`. A slot is created only when every existing one is busy and the repo is under its size. Otherwise the lease throws `PoolFull` and the ticket waits. Broken slots count against the size, so a broken slot never causes a replacement copy. It shows up in `radar doctor` instead.
2. **Lease before disk.** The slot is reserved in the database before git touches the disk. Every failure after that hands it back in one of three ways. It's free if it's a clean worktree that can switch branches, and dropped if it never reached disk. Otherwise it's `broken` with the reason (a `slot_broken` event, in the lead's news). A lease that breaks its slot throws `SlotBroken`, and the conductor puts the ticket back without counting an attempt: the checkout failed, not the ticket. Nothing is orphaned.
   - A checkout borrowed for a moment outside a run (a push, opening a PR) records the process holding it (`holder_pid`). That process can die before giving it back, for example in a restart during a pre-push hook. The conductor then gives it back clean on its next tick (`reclaimBorrowed`). `radar doctor` names it.
   - A slot can be leased to a ticket that nothing runs in any more: not running, not borrowed, and its last run's agent gone. It goes back the same way on each tick, with its work saved as in 5 (`releaseStuck`).
   - `radar pool repair` gives one back on the spot. It refuses, and says why, while something still works in it (`leaseInUse`).
3. **Stable branches.** A ticket's branch is set at its first claim and never renamed. A retry resumes it.
4. **Dependencies follow the lockfile.** A slot records a fingerprint of its lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `uv.lock`, `Cargo.lock`). The repo's install command runs only when that fingerprint changes. Installs are serialized machine-wide with a lock, because concurrent installs into a shared package store can corrupt it (pnpm's `ENOTEMPTY` race).
5. **Release never loses work, and never throws away caches.** Uncommitted changes become a WIP commit on the ticket's branch, with a `Radar-WIP: true` trailer. Then the slot detaches.
   - A run that stopped part way through a merge, rebase, cherry-pick or revert is different. Its files, conflict markers and all, go to a salvage ref instead of the branch. Then the operation is ended: a cherry-pick or revert quits, keeping the commits it made, and the others abort.
   - If such an operation is left in a clean slot, a lease ends it before the slot switches branches. `radar pool repair` ends one too.
   - Ignored files (`node_modules`, `target/`, `.turbo`, `.venv`, `dist/`) stay, because the next ticket on the repo needs ~99% of them.
6. **Deletion is explicit and slow.** Only `radar pool shrink` removes slots. It renames them into `trash.noindex/`, which is instant on the same volume. `radar trash empty` then deletes entry by entry with pauses. On macOS it re-runs under `taskpolicy -b`, which means efficiency cores and throttled I/O.
7. **Disk budget.** Creating a slot and running an install both first check free space and free inodes against `config.budget`.

**Opening a PR outside a run.** This covers `radar pr create --ticket`, and a draft's PR opened from the inbox or by `retryPrOpenings`.

- The branch is read in the clone. A branch already on its push remote at the same commit opens with no checkout at all (`remoteHead`, one `git ls-remote`).
- Only a push borrows a checkout (`withCheckout`, through `createPr`'s `pushFrom`). So the repo's pre-push hook runs in a checkout of that branch, never in the clone's working tree.
- A push that finds the pool full fails with `retry` (`pr_create_failed`), and the opening then goes first. While it waits, it holds one checkout back from new work for itself (`openingsAwaitingCheckout`). It does the same while an opening is under way (`pr_opening`, up to five minutes). That count is subtracted from the conductor's room per repo and stream groups.
- `retryPrOpenings` tries it again as soon as such a checkout is free, and every two minutes regardless.

**Docker.** Each slot gets `COMPOSE_PROJECT_NAME=radar-<repo>-s<n>` and a port block (`RADAR_PORT_BASE`). Containers and volumes therefore belong to the slot and are reused from ticket to ticket. The number of stacks is bounded by the pool size, not by the number of tasks. Compose files that hardcode `container_name:` or host ports defeat this. Use `${RADAR_PORT_BASE}`-relative ports.

`src/pool/leftovers.ts` clears what a ticket's agents start outside that project. A container or stack is named for a ticket when a word in its name is that ticket's id, or the id's six characters. The ticket must be in the database.

- On release, it removes containers and stacks named for the ticket, with their anonymous volumes (`docker rm -f -v`, `compose down --volumes`).
- On the Docker check and at start-up (`docker_leftovers`), it removes:
  - Containers and stacks of any ticket that no slot holds and that isn't in progress.
  - Images tagged for a done or cancelled ticket.
  - Dangling volumes of a free slot's project or a finished ticket's stack.

Processes a run left, such as a dev server or a watcher, are found by the `RADAR_TICKET` and `RADAR_EPOCH` in their environment (`src/lib/run-processes.ts`). They're never found by process group, which a backgrounded command leaves.

- The worker stops its run's processes as the agent or script exits, before the hand-back, sparing itself and its ancestors.
- The conductor sweeps every five minutes for local runs ended `PROCESS_GRACE_MS` ago. Each worker machine sweeps every five minutes for runs it isn't running.

A repo's `steps.env` gives the agent variables resolved after `up` (`resolveEnv`). `${VAR}` comes from slotEnv, and `{port:svc:port}` from `docker compose port`. Like the steps, it's person-only.

A worker's ask about its own ticket keeps its slot until the agent exits (`finish`'s `keepSlot`). That holds whatever the ticket does meanwhile: answered, moved or closed. `finishRun` releases the slot at the agent's exit unless the ticket runs again. Until then, the ticket's next run waits rather than share the checkout (`lastRunStillIn`). It waits while the asking run's pane is still open, for at most `KEPT_MAX_MS`. A pane closed under its agent leaves the slot to `releaseStuck`.

**macOS indexers.** Spotlight on current macOS ignores the old `.metadata_never_index` marker. It honours a `.noindex` suffix on a directory name, though, and skips dot-directories. That's why `~/.radar/pool.noindex` is named the way it is. Time Machine gets a sticky `tmutil addexclusion`, tried once per directory. APFS snapshots still hold deleted files until they're reaped, which is one more reason not to churn millions of files.

### Why a pool rather than a worktree per task

Every orchestrator we surveyed makes a worktree per task or session and installs dependencies in each one. That includes Claude Code's worktrees, the Codex app, Claude Squad, Conductor, Vibe Kanban, uzi and Crystal. Their docs and issue trackers describe the result: tens of GB lost to leftover worktrees, and caps like "keep the 15 most recent". The closest thing to Radar's approach is Codex cloud. It caches the result of its setup script and reruns only a cheap maintenance step. A pool does the same locally: keep the warm environment and pay only the delta.

### Checkout setup (src/pool/steps.ts, src/machines/health.ts)

Beyond the install, a repo can have four steps (`repos.steps`), each an argv with a timeout:

- `setup` and `up`, on every lease.
- `health`, run until it passes, which is the gate before the agent starts.
- `down`, on release.

Steps run in `runAgent` after the install, on whichever machine the run is on. A worker machine gets the repo's steps with its own overrides on top (`radar machine set <name> --step <repo>.<step>=…`). Each step runs in its own process group with the checkout's variables (`COMPOSE_PROJECT_NAME`, `RADAR_PORT_BASE`), the agent environment's allowlist (no tokens) and Docker's own settings. On its timeout it gets SIGTERM, then SIGKILL.

A failed step throws `SetupFailed`. The run ends with `stopKind: "setup"` before the agent starts. `finishRun` puts the ticket back without an attempt and tells the lead (`setup_failed`, with its `blame`). Who waits depends on the blame:

- **The ticket's branch.** The first failure on a machine for a repo, or another for the same ticket, is blamed on the ticket's branch. Only that ticket waits (`defer_until`). The wait is ten minutes, doubling to four hours, by its failures over the last day.
- **`spread`.** A failure for a second ticket, before any checkout gets ready there, is `spread`. When another machine can take the repo, the pair is recorded as unhealthy (`repo_health`, the same backoff). Placement skips it, so tickets run elsewhere.
- **The only machine.** Here each ticket keeps its own wait, because a branch lacking what the step needs mustn't stop the repo's work that can still run. Once `ALONE_TICKETS` (3) different tickets have failed in a row, the pair is recorded too (`stops`). The person is then asked to fix it (`askSetup`, `src/conductor/person-asks.ts`), and yes runs `recheck`.

Once a pair's wait ends, one of its tickets tries at a time (`unhealthy` reads the runs started since). That ticket also waits a little past the pair's next wait, so the next try is another ticket's. A run still in flight when the pair was ruled out doesn't extend the wait (`markUnhealthy`, `src/machines/health.ts`). A run that reaches `start` on a machine clears its pair (`markHealthy`). A failed `down` only logs. At start-up, the conductor and each node stop `radar-*` compose projects no leased checkout holds (`sweepCompose`).

A compose file doesn't turn the steps on by itself, because one meant for deploying would start on every lease. `radar repo services <repo> compose` does. Steps are the person's to set: the policy refuses `radar repo step|services` and `radar machine set` from agents.

### Dependency sharing options

The default is a per-slot `node_modules` plus your package manager's shared store. pnpm on APFS clones files from the store, so it uses little space, but it does create a new inode per file. That cost is paid at most `pool_size` times, never once per task.

pnpm's global virtual store (`virtualStoreType: global`) would make each `node_modules` almost entirely symlinks. It is still experimental and has hoisting caveats, so it's opt-in through your own pnpm config. Don't symlink `node_modules` between worktrees. It breaks when branches have different lockfiles, and it breaks `git worktree remove`.

## The conductor (src/conductor/conductor.ts)

The conductor is a foreground loop that runs in the `conductor` tab. It ticks every 5 s by default. Each tick:

1. **Settings.** If config.json changed, the conductor reads it again (`followConfig`). The change can come from the UI, `radar patch config` or `radar models`. It applies from this tick, with no restart.
2. **Reap.** Expired leases are released. The slot's work is saved as a WIP commit and the slot is freed. The ticket is retried with backoff, or parked once it has failed too often.
3. **Tidy.** The pane sweep (`sweepPanes`, src/herdr/panes.ts) closes the panes Radar recorded whose owner has ended, once their grace has passed. The grace is `tabGraceMs` (1 min) after a clean hand-back. That's done, review, cancelled, backlog, or back to `todo` without an error: a round, a step-back, a re-brief. It is `failedTabGraceMs` (15 min) after a failure, long enough to read what went wrong. See "Panes" below.
4. **Start.** Ready tickets start within `maxWorkers` and each repo's free capacity, a higher-priority stream's first. Each ticket takes a worker and a checkout (`StreamRoom`):
   - The worker is its stream's reserve, else General's while its stream is under its cap.
   - The checkout is its stream's, else General's, else a lending stream's.

   Then the ticket is:
   - **placed** on a machine that is enabled, has room under its own `max_workers`, and has every label the ticket `needs:`.
   - given a **configuration**: its own, or its role's first that's switched on, installed, and on a connection that isn't held or over a cap ([MODELS.md](MODELS.md)).
   - claimed, given a slot, and launched in a new tab running `radar work <id> --epoch <n>`, with `RADAR_ROUTE` naming its configuration.

   A ticket that can't be placed or has no runnable configuration waits, and the log says why. So does a ticket its stream may not start now (`startBlock`, src/tasks/autonomy.ts). That happens when the stream is held, or when the stream is below autonomy 2 and the lead queued the ticket without the person's yes. Follow-through on an open PR (`prFollowThrough`) waits only for a hold with `--all`. A held stream's reserve is lent as if it had nothing ready.
5. **Drive.** Plain code (`driveTick`, src/tasks/drive.ts) looks for work that isn't happening. See "Driving" below.

**No claim churn.** Capacity is checked *before* claiming. A full pool means the ticket waits, with no claim/release events.

**Holds are per connection, or per model on one.** An agent can die because it's down: a usage limit, a provider's credit error, a lost login. It can also keep dying within seconds. Either way, the conductor stops starting work on that connection, such as `claude/subscription` or `pi/openrouter`. Roles whose list goes on to another connection fall through to it. Such a death costs its ticket no attempt. How long the hold lasts depends on its cause:

- **A lost login** holds `HOLD_MS`, doubled for each probe that finds it still lost, up to `LOGIN_HOLD_MAX_MS`. The person is asked once in their inbox (`askLogin`, `src/conductor/person-asks.ts`), and a yes lifts the hold (`liftHold`). Nothing else starts that agent meanwhile. There is no limit check, and the lead goes back to it only once the hold is lifted.
- **A usage limit** holds until the reset the agent names, with one probe an hour in case it lifted early. One that names no reset (a spend cap, credits run out) holds `LIMIT_HOLD_MS`, doubled for each probe that meets it again, up to `LIMIT_HOLD_MAX_MS`. A Claude Code connection is also checked every 5 minutes with a tiny call (`limitCheck`), and one that goes through lifts the hold (`limit_lifted`).
- **A usage limit that is one model's own** holds only that model on its connection. The agent shows this by saying to switch to another model (`isModelLimit`, with each adapter's `down.model` words). The connection's other models keep starting, and its `workers_held` and `limit_lifted` name the model.
- **A spending cap** set to hold works the same way. One set to warn tells the lead (`budget_reached`).

Every start asks one question of a configuration: is it held (`routeHold`)? The conductor, `runRole`, the review gate's second reviewer, the lead and the briefing all ask it.

After any hold, one worker goes first on what was held. It's counted from its claim, which names its connection and configuration. The rest follow once it's past the quick-crash window. Only a run that started after the failure shows anything. A run that began before the failure and ends after it neither ends the hold nor counts as the probe.

`radar resume` ends every hold. `radar resume <connection>` ends that connection's, its models' included. `radar resume <connection>/<model>` ends one model's.

**Driving: news about what isn't happening** (src/tasks/drive.ts, docs/plans/driving.md). Everything else that reaches the lead is an event something did. An empty queue makes no event, so on its own nobody hears that it stays empty. Each tick, plain code (no model) records these events:

- `stream_starved`: a stream has had nothing of its own ready or running for 10 minutes. It counts only when the stream isn't held, has a reason to be working, and has open work not all waiting on the person. A reason is a reserve or a milestone (`workReason`), and an `on_demand` stream has none. Work waits on the person when it's handed back for their review or merge, or has an ask to them (`onPerson`). What its lent workers do for General doesn't count, so the busy-day stall (PR rounds filling the lent reserve) is caught too. General is starved when it has nothing ready or running, isn't held, and a worker here is idle. The event repeats at most every 30 minutes, and only when the stream's state changes. That's a new spell of idleness, different work to hand, or a new audience after a change of level.
- `chain_dead`: todo tickets wait behind a blocker that isn't moving. The blocker has sat in backlog for 10 minutes, or waited on the person for a day. Waiting on the person means an open ask, or a review not assigned to the lead. The chain is followed through open tickets only (`todoDownstream`), so a done or cancelled ticket blocks nothing. Recorded once per blocker per state.
- `parked_planned`: tickets the lead filed sit in backlog with no blocker, no reason and no failure, for a day. Recorded once per ticket.
- `stream_hold_overdue`: a hold is past its `--until`, or a week old without one. Recorded once per hold.

Each event carries `to` and `text`. `to` is where the stream's **autonomy** sends it:

- Level 0, `page`: only the stream's page.
- Level 1, `inbox`: an ask in the person's inbox whose answer acts. It queues the blocker or resumes the stream.
- Level 2, `lead`: the lead's news, merged into one wake per tick by `leadEvents`.
- Level 3, `plan`: a plan pass (see Autonomy below).

At level 1 the conductor also puts each batch the lead queued in a stream into the person's inbox (`stream-batch:<name>|ids`). A yes records `batch_approved` per ticket, which `startBlock` reads.

**Autonomy** (src/tasks/autonomy.ts). Each stream has a level, a ceiling and a pin. The level is `autonomy` (null: config `autonomy`). The ceiling is `autonomy_max` (null: config `autonomyMax`). General's are the config's `autonomy`, `autonomyMax` and `autonomyPinned`. What applies is the level, never above the ceiling. The levels:

- **0 `off`**: only the person queues. The lead's filing there becomes a proposal, and the resource layer refuses its move to todo.
- **1 `ask`**: what the lead queues waits for the person's yes.
- **2 `queue`**: the lead queues its planned work.
- **3 `plan`**, the default: a stream that starves files its own plan pass (`src/tasks/planpass.ts`). The pass is a read-only `stream-planner` ticket. Its hand-back is a batch of 1 to 6 items: backlog tickets to queue, proposals to accept, new tickets with blockers. The batch is checked at hand-back, and `planProblem` refuses a bad one while the planner still runs. It's applied in one transaction (`applyPlan`, event `plan_applied`, quiet news for the lead). A pass that queued nothing isn't repeated until the stream's starved key changes. A stream with nothing to plan from (no backlog, proposals, goal or milestone) goes to the lead as at level 2.
- **4 (`drive`)** is refused as not built.

`setAutonomy` keeps who sets what, in code as well as in the policy (`PERSON_ONLY_CMD`). The ceiling and pins are the person's. The lead sets the level with a reason. It may lower a pinned level, never raise it. A level the person sets pins it. The lead counts as the lead here however its command is recorded: `agent:lead`, or `human:<you> via lead` from its attended session (`isLead`). Every change is an `autonomy_set` event, one per field.

**Holds** are a stream's state, set by the lead or the person. The state is `held_why`, `held_since`, `held_until`, `held_all` and `held_by`, and its events are `stream_held` and `stream_resumed`. General's hold is config's `generalHold` (`{why, since, until, all, by}`, set with `radar stream hold general`), which a running conductor follows like any setting. `holdOf` reads either.

A held stream starts no new work (`startBlock`). Follow-through on a PR still open still starts unless the hold is `--all` (`held_all`). Follow-through is the PR's own round or review, or a step-back labelled with it (`prFollowThrough`, src/prs/closeout.ts). A PR whose rounds a hold stops names the hold first in its waiting text (`prHold`, src/prs/hold.ts).

A held stream isn't starved, and takes no work an agent queues. The resource layer refuses the lead's create-into-todo or move-to-todo there (`queueHeld`), naming the hold and how it ends. The person's queuing waits for the hold. Invariant `held-stream-starts-nothing` covers General too, and allows PR follow-through under a hold that isn't `--all`. The web UI shows every hold as a banner (Home, the stream's page, the Pull requests page) and a badge (the Workstreams list, each PR). Each has a Resume button, which calls `POST /api/streams/resume` and is the person's only.

Beside the loop run the PR follower, the lead's news, and every module's `CONDUCTOR_JOBS`. The loop starts each one and never waits on it (`startJob`, `src/conductor/jobs.ts`), and one still going isn't started twice:

- connected services' polls (services)
- meetings and messages in (ingest)
- settling and watching experiments (evals)
- the hourly invariant check (invariants, see AGENTS.md)
- grading outcomes, reading public model data and fitting abilities each day (fit)

A job reaches the internet only through the conductor's `fetch` (`ConductorCtx`). `radar conductor` passes it and tests leave it out, so a job skips what needs it there and no test touches the network.

A break of an invariant is an `invariant_broken` event. It shows in the lead's news, and on Home for a week. The person acknowledges one with `radar eval ack` or Acknowledge on Home (`invariant_acknowledged`, `{ invariant, through }`, `src/invariants/acks.ts`). Home then leaves out its breaks up to `through`, so a later break shows again. Only the person may acknowledge a break. The policy refuses `radar eval ack` to every agent, and the code refuses any actor but the person's, the lead's `human:<you> via lead` included. The event log and `radar eval invariants` keep every break.

**How the lead hears news** (`src/lead/wake.ts`). Nothing relies on the lead remembering to listen. At each point the lead could miss news, Radar's code asks one thing: the lead's news at this point (`leadNews`). `leadNews` moves the lead's cursor past what it hands over. The harness the lead runs on delivers it in its own way, through its adapter (`hook.prompt`, `hook.stop`):

- **With the person's message**: the prompt hook.
- **As the lead's turn ends**: `radar hook stop`. Claude Code, Codex and Grok Build call it from their Stop hook and carry on with the news. The hook returns a block, with the news as the reason, so the lead never goes idle with news unread. In pi, the guard extension calls it when a run settles.
- **While the lead is idle**: pi's extension also asks every ten seconds and sends the news in itself, starting a turn. Each ask beats a heartbeat (`listenerAlive`). Claude Code, Codex and Grok Build can't be woken from inside. For them the conductor (`LeadWaker`) wakes the lead once news has waited 30 seconds with no heartbeat. It sends one short line, `[conductor] N updates waiting: radar events`, never the updates themselves, because a long line is taken as a paste and its Enter lost. The line goes through `deliverToLead`, below. The waker counts the lead woken (its own cursor, `lead-woken`) only once the turn is seen to start. It never moves the lead's news cursor: the news reaches the lead by `radar events` or as the woken turn ends. `leadWake: quiet` turns the waker off.

**Decisions left waiting** (`src/lead/pending.ts`). Three things each reach the lead once, as news:

- a worker's ask to the lead
- a proposal (outcome `propose` or `already-done`, a step-back's included)
- a ticket assigned to the lead

The conductor reminds the lead of any that has waited 15 minutes (`remindLead`, each tick), at most once per item an hour. The reminder is a `lead_pending` event, which the waker delivers like any news. The briefing and `radar now` list them all with their age every time.

A new harness answers `hook.stop` like the others. If it can wake itself (an extension, a push API), it delivers from there and beats the heartbeat. The conductor then stays out of its tab.

**Typing into the lead's tab** (`deliverToLead`, `src/lead/deliver.ts`). Every line Radar's code sends into the lead's pane goes through this one function. That covers the waker's line, each session's first message, the carry-over after a switch, and the person's messages from the web UI. It reaches the tab through `LeadIO` (`HerdrWakeIO` in production, a fake in tests). It reads the harness's screen through its adapter's `tui` (the submit key, and what's in the input box), never its name. On each look it:

- Waits while the lead is `working` or `blocked`, or Herdr can't say (`unknown`). A session's own first message is the exception, as `radar lead` knows its agent is there.
- Waits until the input box has been empty, and the screen unchanged, for two looks in a row, so the person isn't mid-typing.
- Never types into a box holding the person's own text, however still. That's `deferred`. Whatever the line carried still reaches the lead by its hooks, since nothing was marked delivered. The screen is read with its styling. Text drawn faint in the box (a placeholder, a suggested next prompt) is the harness's own, not a draft.
- Sends Radar's own text left in the box with Enter again. That's a `[conductor]` or `[radar]` line whose Enter was lost. Anyone else's text is a draft (`hasDraft`).
- Sends one line as text and Enter in one call (`herdr pane run`). Several lines go as a bracketed paste, then Enter once the box shows it.
- Confirms the turn started, and only then calls it delivered. The turn has started when the agent goes to `working`. It has also started when the line shows above an empty box more often than it did before it was typed. If not, it presses Enter once more. That Enter is pressed only on a box with something typed in it. On an empty box it could send the harness's suggestion as the person's words, so the delivery fails instead.

Each delivery is an event, `lead_message`, with its `outcome` (`delivered`, `deferred` or `failed`) and `via` (`wake`, `first`, `switch`, `ui`). So a failure is in the event log. Waiting isn't recorded. A short lock row (`lead-typing`) keeps the conductor, `radar lead` and the web UI from typing at once.

**Talking to Radar from the web UI** (`src/lead/chat.ts`, the Radar panel). The person's message goes into Radar's tab as if they typed it there, so the lead hears it as the person. It goes through `deliverToLead` like the waker's line (`LeadIO`, with `HerdrWakeIO` from `radar ui` and a fake in tests). Every tool call it leads to still goes through the policy engine's hooks like any other.

- **Sending** (`LeadLine`): `POST /api/lead/messages`, behind the UI's token, Origin and Host checks. `typedProblem` (`src/policy/policy.ts`) refuses a message from anyone but a person, and an empty or over-long one. It also refuses one starting with `/` or `!`, since a slash command or a shell line would run, not be read. Escapes and control characters are stripped. The message is recorded (`lead_message`) and typed through `deliverToLead`. It's typed only when the tab is idle (not `working` or `blocked`) and its input box is empty and still. A permission menu counts as a draft. Messages go one at a time with a pause after each, and each counts as typed once its turn is seen to start. Otherwise a message waits, oldest first, and the UI's server delivers it on its tick once those conditions hold (`lead_message_typed`). The person can take a queued one back (`lead_message_dropped`). The queue is these events, so it lives as long as the event log. It's delivered only while `radar ui` runs. With no Radar tab open, the panel says so and how to start one. It never starts one.
- **Reading** (`LeadTranscript`, `SessionFold`): the panel reads Radar's own conversation through its harness adapter's `sessionLog`, never by the harness's name. `file` finds the conversation, and `parts` splits each line into text, tool calls and their results. To pick the conversation, it first takes the `lead-started` row `radar` writes as it starts the lead. A `lead_switched` newer than that row wins, naming the harness it's moving to. Next it tries the `lead-session` row, then the newest in Radar's home. The session has a `key` (harness, conversation, configuration) that changes on every start and switch. The server re-reads it when either changes, `/api/stream` sends `lead`, and the panel's transcript query is keyed by it. So the panel follows a switch either way without a reload, and shows the configuration Radar runs on. The person's messages and Radar's replies come through whole. Each tool call folds to one line with its result attached. Reminders and subagent lines are left out. The file is read incrementally, and `/api/stream` sends `lead` when it grows. An adapter with no `parts` (Grok Build today) gets a panel that shows what was sent from it and says why there's no more.

The conductor never waits on an install or an agent. `radar work` (src/conductor/worker.ts) does both inside the worker's own tab, where you can watch them. It:

- heartbeats the lease.
- brings dependencies up to date (usually a no-op).
- runs the agent on its configuration: the harness, the model, the effort, and the connection's credentials. The effort is the ticket's, moved to a level the model has and the person left on.
- prints its steps to the tab and to `logs/workers/<ticket>-<epoch>.log`.
- when the agent exits, hands the ticket back:
  - A code hand-back (`radar done`) goes through the review gate first, while the worker still holds the checkout.
  - A clean exit without `radar done` can still hand back from its final message (`handBackFromReply`, src/conductor/handback.ts). The final message is the final text of a headless run's stream, `RunEnd.reply`. It must hold exactly one `radar done` for its own ticket, or naming none. A mention with nothing to run ("I couldn't run `radar done`") isn't one. The words are read with the command's own parser (`doneRequest`) and applied through `handBack` as the run's own: checks, then the gate. The result is marked `handback_from_reply` (`applied`, the command, or why not). Nothing else in the message runs. These are refused:
    - more than one command
    - a `radar done` for another ticket
    - words or flags the command doesn't take
    - anything that needs a shell (an expansion, a redirect, a chained command)
  - A role with no shell (no `bash` in its `tools`) can't run `radar done`, so its final message is its hand-back. The whole message is the handoff, unless a command written in it holds at least half of it. `howTo` tells such a run so.
  - Any other clean exit without `radar done` goes to `review` with its whole final message as the handoff, and the reason when a `radar done` in it wasn't applied.
  - A run that ended without handing back keeps the answers it was given (`answersCarried`, src/inbox/asks.ts) in the ticket's handoff, however it ended, so the next run has them.
  - A crash goes back to `todo` as a failed attempt, unless the agent was down.

The hand-back itself, `finish`, is in `src/tasks/finish.ts`, below the worker. It frees the checkout, releases the claim and pushes the branch. Beside it is `handBackClaimed`, for a claimed ticket handed back by someone other than its run: the lead, the person, the web UI. It asks a worker still running the ticket to stop and hand it on itself. The conductor sweeps the stops nobody answered.

**Where workers run.** The conductor starts workers through a `Launcher` interface. Production uses `HerdrLauncher`: a pane per worker in the shared `workers` tab. It creates panes over Herdr's socket, so the worker's environment never appears in `ps`. Tests use a fake, and the incident replays use the real launcher on an in-memory Herdr (`FakeHerdr`, test/fakes.ts). Other multiplexers (tmux, zellij) can implement the same methods. No test reaches the person's Herdr: `test/setup.ts`, loaded before every test file, points Herdr's socket and CLI at paths that don't exist.

**New code** (`src/lib/restart.ts`). The long-running processes load their code once. The conductor, the web UI's server and the hub each watch `codeStamp()` every 30 s. The stamp is package.json's version and the newest change in the code's tree. Each exits with `RESTART_EXIT` (75) once the stamp has changed, stayed the same for `STABLE_MS`, and `radar help` runs on it. Their tabs run them in `restartLoop`, which sets `RADAR_RESTARTS` and starts them again on that code. It also starts them again, after 5 seconds, when they crashed or something outside Radar killed them (any exit but 0, 129 and 130). The conductor stops in good order on SIGTERM, then exits 143 (`TERMINATED_EXIT`) so its tab knows it wasn't the person. Started any other way, they log once that they run old code (`code.changed`). New code that doesn't load is logged (`code.broken`) and not tried again until it changes. `radar lead` is never restarted under the person. The MCP tools server follows new code per call (`src/tools/cli.ts`).

**Panes** (`src/herdr/panes.ts`, table `herdr_panes`). The launcher records every pane Radar opens as soon as Herdr has split it, before its label or its command. That covers a worker's pane, a scheduled job's or ingest's, and a worker machine's viewer of one of its runs. The row holds the pane's id, workspace, tab, the label Radar gave it, and Herdr's terminal id when it reports one. It also holds the owner: a run's ticket and epoch, a job's name, or a viewer's run.

The sweep closes a pane only when all of these hold:

- Radar recorded it.
- Its owner ended. A run has ended when its row ended or its claim moved on. A job has ended when it recorded its end, or after two hours. A viewer has ended when its run exited.
- Its grace passed.
- It's in the configured workspace.
- Herdr's pane with that id still has the identity recorded. Herdr's ids start over when it restarts. So an id that now belongs to another pane is left alone, and the recorded one is marked gone.

A pane is marked closed only when Herdr confirms it: the close went through, or the pane or its workspace is gone. A close that fails keeps the pane open in the table with the error. It's retried with backoff (30 s, doubling, at most 30 min). So a pane whose command never started, a failed job's, and one whose close timed out are all closed in time. A pane Radar didn't open never is.

A worker machine's daemon sweeps its viewers itself (every 30 s). When it starts, it closes the viewers of runs an earlier daemon left. Runs from before panes were recorded fall back to their `workers` row (`tab_closed`, set only once the close went through). `radar stop` ends every run it releases (`endWorker`). It marks closed only the panes in tabs Herdr closed, which is all of them when it stops Herdr. Each sweep first forgets rows of panes closed more than 30 days ago. Open ones are kept however old.

Two invariants watch this. `pane-has-live-owner`: no recorded pane stays open past its grace by more than ten minutes. `released-run-ends`: no run's row is left open after its claim was released.

## Machines (src/machines/machines.ts)

A machine is where workers run. There are two kinds: `local` (this machine, the hub) and worker machines (`kind: node`). Radar makes `local` the first time it's asked for, with what it detects (CPUs, memory, a GPU). A worker machine reports its own on every poll, with the harnesses it has installed. Placement (`placeTicket`) takes the first machine that is:

- `online`. `local` always is. A node is online when it has joined and polled in the last two minutes (`ONLINE_MS`).
- `enabled`, with room under its own `max_workers` and the global `maxWorkers`.
- labelled with everything the ticket `needs:`.

`local` comes first, and only while the repo's checkout pool here has room. A worker machine keeps its own pool. The configuration is then picked from the harnesses the chosen machine has.

### Trunks (src/pool/trunk.ts, src/pool/land.ts)

A trunk is a local branch that collects landed work (tickets with `land: local`) and goes to the remote as one PR. Every way a trunk moves is a `radar trunk <verb>`, and each verb names what moves and whether it rewrites:

- `create`, `status` and `assign`.
- `land` (`radar land`). It also lands a done ticket that never landed, once.
- `land-branch`, `pull-fast-forward`, `push-fast-forward` and `open-pr`.
- `rebase-onto-base`, `push-rebased` and `adopt`, which rewrite. `adopt` makes a branch rebased elsewhere the trunk, and refuses to drop commits landed since.

Raw `git push` stays refused. So these and `radar pr push-fast-forward|push-rebased` are the only push paths, and each records its before and after commits.

- **Who may**:
  - The person: anything.
  - The lead: a push only when the repo's `trunk_push` isn't `ask`. A rewrite only with `--ask <id>`, or when `trunk_push` is `rewrite-with-lease`. The ask is a question naming the trunk that the person answered with its first option. `rewrite-with-lease` is the person's standing yes for that repo.
  - A worker: `land-branch` and `push-fast-forward` on the trunk its ticket owns (`tickets.owns_trunk`, set by `radar trunk assign`). The push follows the same setting. Never a rewrite.
  - The policy refuses the rest by role. The code checks the actor's ticket.
- **Refusals over guesses**. Radar refuses instead of guessing when it finds:
  - a diverged remote (it gives the counts)
  - a remote ahead (pull first)
  - a dirty checkout of the trunk
  - a rewrite while a ticket runs on it
  - Radar's WIP commits
  - the pre-push hook failing
- **Pushes run in a checkout of what's pushed** (`withCommitCheckout`). That's a free pool checkout with its deps current. It's given back clean, by the conductor if the push's process dies. So the repo's pre-push hook checks the trunk with the repo's tools. `rebase-onto-base` moves the queued tickets' branches with the trunk. A branch that conflicts is left as it was, and the command says so.

### Worker machines (src/node/, docs/plans/machines.md)

The hub is the machine with the database. A node is a worker machine running `radar node run`. Everything between them is code: no model takes part.

- **Trust** (`src/machines/trust.ts`, with the machine records it vouches for). The hub has a self-signed certificate (`<home>/hub/`). Every join code carries its fingerprint, and every node pins it. A join code (`radar machine add`) is good once, for ten minutes, and is traded for the machine's token. Each run gets its own token (one ticket, one epoch, one machine). Only hashes are stored.
- **The hub** (`hub.ts`, `radar hub`, HTTPS on `hubPort`). Mutating calls carry an idempotency key (`api_requests`). Its routes:
  - `/node/join`.
  - `/node/poll`. It long-polls up to 20 s. It returns work, and the runs to stop because their claims moved on.
  - `/node/salvaged`.
  - `/git/<repo>/…`: git's smart HTTP via `git http-backend` (`git-http.ts`). Its pre-receive hook accepts only the branches of tickets that machine holds, and its own runs' salvage refs.
  - `/run/<call>`: the worker API for one run.
- **Versions** (`src/lib/version.ts`). Every poll carries the node's Radar version and the protocol's. A node that doesn't match the hub exactly gets no work, only why (`machines.refused`). `radar machine list` shows it, and the lead is told once. The guardrails are code, so a node on another version would apply other rules.
- **Assignments** (`assign.ts`). The conductor claims the ticket as it would for a local worker. Then `startOnNode` records an assignment, and publishes the commit to start from as `refs/radar/start/<ticket>` (chosen by the pool's own `startRef`).
  - A machine can stop taking work before it picks an assignment up: offline, switched off or refused (`noWork`, the same test placement uses). The assignment then goes back to the queue at the conductor's next tick (`withdrawUnpicked`, `assignment_withdrawn`). It costs the ticket no attempt.
  - A hub that starts refuses each machine whose last poll came from another version (`refuseStale`). So nothing is placed on one between the hub's start and its next poll.
  - The hub keeps the settings in use when `config.json` doesn't load (`followConfig`), so a bad file never fails the runs' calls.
  - An assignment carries the machine's pool size for the repo (`radar machine set <name> --pool <repo>=<n>`, default 8).
  - It also carries a **spending limit for the run**: what's left under its connection's tightest cap, split between the runs on that connection (`runSpendLimit`). The hub keeps the real count. The limit only bounds what a node cut off from the hub can spend. The node stops the run when the agent's reported cost reaches it (`stopKind: "spend"`), which costs the ticket no attempt.
- **Placement** tries the machine that ran a ticket last first (`tickets.last_machine`). Its checkout, install and services are warm.
- **The node** (`node.ts`) dials out, long-polls, and runs each assignment as `radar node work-run`. Runs reach the hub through the daemon's loopback door (127.0.0.1, a random port and path). The door forwards over the pinned connection with the machine's token. So git, the agent's `radar` commands and its hook need neither the certificate nor that token. A run mirrors its ticket into the node's own Radar home, so the pool, the policy and the stuck detector run unchanged. Its repo is a bare clone of the hub's.
- **The worker API boundary** (`src/conductor/worker-api.ts`). The run loop (`runAgent`) reaches the hub only through `WorkerApi`. `LocalWorkerApi` calls the functions directly: `runWorker` runs the loop with it, for a worker on the hub. `RemoteWorkerApi` (node.ts) goes over HTTP. The calls:
  - `start`. The hub compiles the context. For a node, it also sends the role file and the role's skill folders. The node writes them into its own home and points the prompt's skill paths there (`src/node/skills.ts`).
  - `heartbeat` and `output`.
  - `events`: tool calls, refusals, stuck warnings, secrets seen.
  - `live`: the agent's context now (below).
  - `ended`: usage and exit. The hub settles the code.
  - `finish`.
- **Vitals** (`src/machines/vitals.ts`). Every poll also carries the node's vitals:
  - CPU, measured between two samples, so a daemon's first is unknown.
  - Memory. On macOS it comes from `vm_stat`, as free plus inactive and purgeable pages.
  - The disk Radar's home is on, against `budget.minFreeGiB`.
  - Load and uptime.
  - Docker's last reading against its budget, and its last five prunes. The Docker check stores the reading as it runs, because `docker system df` is too slow to run per sample.

  The hub cleans each sample, since it's another machine's word: it's clamped and stamped with the hub's clock. The hub keeps one row per machine (`machine_vitals`), with the latest sample in place and a sparkline of at most 60 points a minute apart. The hub samples itself the same way, at most every 20 s, from the conductor's tick and the Machines page's read. Alerts (`vitalAlerts`) show on the Machines page, and nothing acts on them. They fire for CPU or memory at 95 %, too little disk free, and Docker over its budget or under its floor. A node too old to send vitals is unchanged.
- **Live context** (`src/usage/live-context.ts`). The run loop already reads the agent's stream. Each main-thread model request there says how much context the agent holds now. For Claude Code, that's its `assistant` events with their `message.usage`, de-duplicated by message id, with a subagent's left out. For pi, it's `message_end`. `LiveTracker` sends it at most every 5 s, only when it changed, and best effort: a failure never touches the run. The hub keeps one row per running agent (`live_context`), updated in place and fenced by the claim's epoch. `release` deletes it. The ledger still gets the run's requests only when the run ends, and the row is what the UI shows meanwhile. A harness whose stream says nothing of its requests (Codex today) has no row.
- **The agent's commands**. On a node, `radar done|note|new|ask|show|…` (`FORWARDED`) run on the hub as that run. Their identity comes from the run's token.
  - `radar done` first checks the checkout on the node: uncommitted work, WIP commits, the PR draft. Then it pushes the branch to the hub, and sends the draft and the files it touched.
  - `radar pr` is forwarded too, so a PR's rounds run on nodes like any ticket (src/node/forward.ts). A `--file` travels as content. So does the media linked from its text, the command's words or the PR draft. These are written to a folder of the call's own on the hub. The hub refuses a `--file` it didn't receive, and a link that leaves that folder (`layOut`).
  - A push (`pr push-rebased`, `push-fast-forward`, `create`) first pushes the checkout's HEAD to the hub's copy of the ticket's branch, and names the commit. The hub checks the branch is at it (`unpushedHead`). Then it pushes from a checkout of its own pool at that commit (`pushCheckout`, `withCommitCheckout`). So the lease and the repo's pre-push hook run on the hub.
  - Commands that belong to the hub alone (`radar land`, the person's and the lead's) are refused on a node.
- **The base, fresh**. A node's clone fetches `+refs/remotes/<hub's fetch remote>/*:refs/remotes/origin/*`. So its `origin/<base>` is the forge's branch as the hub has it, never the hub's local branch of that name. When the hub last fetched from the forge more than `NODE_FETCH_EVERY_MS` ago, a node's fetch has the hub fetch first (src/node/git-http.ts).
- **Messages** (`radar tell`). A node's hook fetches them from the hub on the event its harness delivers them on. It waits two seconds at most: a hook never hangs the agent.
- **The end of a run**. The node saves any uncommitted work as a WIP commit, pushes the branch, and calls `finish`. The hub starts `radar node finish-run`. It checks the branch out in a temporary worktree. Then it runs the same hand-back as a local worker (`finishRun`): the review gate, the PR, or the exit's own.
- **Commits reach the hub as they're made**. A run pushes its branch whenever its head moves. It checks every ten seconds and never blocks the agent. So a machine that dies loses only uncommitted edits.
- **A node cut off from the hub** (`runAgent`). Each answered heartbeat extends how long the run believes it holds the claim. Past that, the hub has reaped the claim and may have handed the ticket on. So the run stops its agent (`stopKind: "cut-off"`), and two runs of one ticket never overlap. Its uncommitted work becomes a WIP commit. Once the hub is back, the daemon pushes it to `refs/radar/salvage/<ticket>/<epoch>` and reports it (`run_salvaged`, which the lead hears). It never pushes it onto the branch, which another run may own by then.
- **A daemon that dies** (`kill -9`, a sleeping laptop). Each run is in its own process group, and stops itself when its daemon is gone. A daemon that starts stops any run an earlier one left (`sweepRuns`). It gives back that run's checkout and queues its work for salvage. A node prunes its runs' logs after `nodeLogDays` (14).
- **The lead hears** when a worker machine goes offline or comes back (`noteMachineChanges`, each tick). Offline means not heard from for two minutes, and the news names the runs it had. The lead also hears of a machine refused for its version. `radar now` and `radar peek` say which machine a run is on.
- **Private registries** (`registry-proxy.ts`). A node holds no registry credential. Its installs (and `radar deps`) point each private scope in the repo's `.npmrc` at the door's `/registry/<host>/`, with the run's token as npm's credential (`nodeRegistryEnv`). The door passes it on as the run's. The hub forwards GET and HEAD to the registry with its own credential (`radar registry`), only for hosts the run's repo names. Metadata comes back with its tarball URLs pointing through the door. The hub caches tarballs by URL (`<home>/hub/registry-cache`). A registry on the hub's own machine (localhost) is reached over HTTP, any other over HTTPS.
- **Repo hooks** never run on a push to the hub, which is only transport. A push to the forge runs them.
  - When the repo's pre-push hook refuses the push after the review passed, the ticket goes back to its worker with everything the hook printed. That happens twice (`hookRound`). The third time, it waits in review for the person.
  - The hook runs before the push opens its connection to the forge (`forgePush`). Run inside `git push`, a long hook (type-checks, tests) leaves the connection idle until the host closes it, and the push fails though the hook passed. So Radar runs the hook itself, as git would: in the checkout's top folder, with the remote's name and push URL as arguments and one `<local ref> <local sha> <remote ref> <remote sha>` line per ref on stdin (`describePush`). The remote's side is a lease's sha, else what the clone last fetched of that branch, else zeros. Then it pushes the commits the hook checked with `--no-verify`, so the hook runs once. A push it can't describe that way (no refspec, a pattern, a delete, `--tags`) has git run the hook inside the push.
  - The hook runs without `GIT_DIR`, as it would from the person's own clone, so hook managers (husky, lefthook, pre-commit) find the repo from where they run. Git sets `GIT_DIR` for a worktree's hooks, pointing into the person's `.git`. A test that ran git in a temp repo of its own then wrote there instead. When git runs the hook, it runs it through a wrapper that drops `GIT_DIR` (`hookWithoutGitDir`).
  - The hook is code from the branch an agent wrote, so it runs as an agent would. It gets an agent's environment (`agentEnv`), never Radar's, with the checkout's tools first on its PATH. Git itself is found on Radar's PATH, so a `git` planted in `node_modules/.bin` never pushes.
  - A `core.hooksPath` in the repo's own config must point inside the checkout or the repo's `.git`. Anywhere else, the push is refused (`prePushHook`).
- **Radar's own git runs no hooks.** Checkouts share the person's clone's `.git`. An agent could plant a hook there that fires on any ref update (`reference-transaction`, `post-checkout`). So every git Radar runs gets `core.hooksPath=/dev/null` and `core.fsmonitor=false` (`safeGitEnv` in `src/lib/run.ts`). A `git -c` wins over them. The repo's pre-push, the one hook Radar means to run, runs before the forge push above (or, for a push Radar can't describe to it, through `git -c core.hooksPath=…`).

## Models

Every agent run has a configuration, `harness/connection/model@effort`. The person switches on what may be used at each layer, and sets spending caps. The person or the lead sets each role's list. Radar runs the first one that can run now. [MODELS.md](MODELS.md) covers:

- the layers
- the settings
- the availability rules
- how a configuration becomes a process
- what the lead reads to choose
- how the lead switches configurations mid-conversation, and how it goes back (both below)
- how to add a harness (the guide is `src/harness/README.md`)

The lead switches configurations mid-conversation in two cases:

- On every harness whose adapter declares a `sessionLog` (Claude Code, pi, Codex), when a failed call in its log says the agent is down. That includes when the harness quits on its own, since the log is read once more as the session exits. It also includes when the harness pauses at a limit (Claude Code's "Usage limit reached · set to continue automatically at …").
- On every harness, whatever its log says, at its next quiet moment, in either of these cases:
  - Its connection is held at a limit or a lost login.
  - It has sat on a message for five minutes with no tool call and no finished turn (its hooks, `src/lead/pulse.ts`), and its connection's limit check fails.

On a fallback, the lead tries every five minutes to go back into the conversation it had there. It goes back once all of these hold:

- There's proof the limit is gone: a `limit_lifted`, or a limit check of its own.
- Its hooks show it at rest: its last turn ended after the last message and tool call, half a minute ago.
- Nothing is typed in its box.

A wait over ten minutes is recorded with why (`lead_return_waiting`).

## Talking to a running worker (src/conductor/tell.ts)

- **`radar tell <ticket> "…"`** (the lead or the person) leaves a message the running worker reads after its next step. Claude Code gets it from a PostToolUse hook (`radar hook post-tool`). In pi, Radar's extension sends it as a steering message, delivered with the reply to its next allowed tool call. A message the run ends before reading starts the next run.
- **`radar peek <ticket> [--follow]`** shows the worker's last steps, the end of what it printed, and where each message stands. The steps come from the tool-call log the hook keeps.
  - The web UI's worker panel (`/api/workers/<id>/panel`, `workerView` in `src/ui/fleet.ts`) shows on a running ticket's page, and opens from a stream's page. It has a box that sends through `tell`. It's peek plus the worker's:
    - configuration in four parts
    - machine, and whether it's heard from
    - live context against the model's window
    - last step
    - PR
  - A worker on a node reads the same. The hub keeps its output (`/run/output`), steps (`/run/events`) and live context (`/run/live`). Its hook collects messages from `/run/messages`.
- **The fleet** (`fleet` in `src/ui/fleet.ts`, `/api/fleet?stream=&range=`) shows a window of time. A stream's page draws it as its agent network and its lanes. It has:
  - the lanes: you, Radar, and one per worker
  - the events on them: claimed, asked, answered, told, handed back, PR rounds, the gate, released
  - each worker's tokens, steps, time and context
  - Radar's delegations. A delegation is only ever a recorded filing or queueing by Radar or the person, followed by that ticket's next claim. Nothing is inferred.

## The development loop

The development loop keeps a ticket's work good without paying for it twice. Agents write good code and can spend a lot getting there. Left alone, the cost goes to:

- overlapping review passes
- rounds that don't converge
- patching a wrong design one edge case at a time
- briefs whose premise is stale

The research agrees:

- Failed agent runs are long runs that repeat themselves.
- Self-review without running the code doesn't help.
- After two failed corrections, a fresh start beats a third.
- When a test contradicts the spec, agents game the test unless "the brief is wrong" is a legitimate answer.

**Principles.**
1. Evidence over opinion. A finding starts a round only if it's verified (reproduced, or a failing test) and about correctness, security or the brief. Everything else is advice.
2. One gate, as deep as the risk. The worker proves its change works, and one independent review checks it. What the change touches sets the depth, never urgency.
3. Rounds are budgeted, and repetition means redesign. Radar notices the loop and stops it.
4. The brief is a hypothesis. "Already done", "smaller" and "a better approach" are good outcomes.
5. Fresh context beats long patching.
6. Every lesson goes somewhere. A recurring class of mistake becomes a rule or a check.
7. Measure, then tune. Every threshold here is a starting guess, tuned from `radar metrics`.

**Risk and effort** (`src/tasks/risk.ts`). Every ticket has a risk and an effort.

- Risk is `standard` or `full`. It's `full` for a repo marked full, and for high-risk paths such as migrations, auth and validation. It's raised at hand-back when the change touches one.
- Effort is `medium`, `high` or `xhigh`: the worker model's thinking, and the depth of its one self-review.

Risk sets the floor: medium for standard, high for full. The lead can raise either, never lower them. `xhigh` needs a reason. Never `max`.

**Outcomes** (`radar done --outcome`). When a brief has premises nobody checked, or is more than a week old, the worker checks them read-only first. A run ends in one of these:

- Building it.
- `narrow`: it built less, and says what it left out. The rest becomes a follow-up.
- `already-done`, with the evidence and no code.
- `propose`: the brief is wrong, or there's a better approach. The worker says what it found, the alternative and the trade-offs. The lead decides, or asks the person when it changes what they asked for.
- `blocked`.

A proposal counts as tokens saved. The share the lead rejects is counted beside it, so a model that proposes its way out of hard work shows. Workers never weaken, delete or skip a test, or loosen an acceptance criterion, to make a change pass. A wrong test is a `propose`.

**The gate and rounds.** The review gate (below) reviews each head once and verifies every finding. Only verified correctness or security findings block. The worker sorts every blocking finding before fixing any: fix it, refute it with evidence, or file it elsewhere. It fixes the class rather than the instance. It must record an outcome for each finding, and a hand-back without them is refused. Findings carry a fingerprint (file region and class), kept in `findings`. Reviews are keyed by head in `review_runs`, so nothing is reviewed twice.

**Step-backs** (`src/prs/stepback.ts`, `src/review/gate.ts`). Instead of another round of the same, Radar files a read-only step-back. A fresh context reads the brief, the findings and the attempts. It hands back one page as a proposal the lead decides: what was tried, why it isn't converging, two or three alternatives, and a recommendation.

Any of these triggers a step-back. Each is counted since the last step-back, and on a PR also since it last waited only on people or the merge queue (`pr_waiting`):

- a finding back after a round claimed to fix it
- the same CI check still failing after two rounds on it
- a blocked third review
- the round budget used up. Only rounds a model ran count: a script role's round (such as a rebase) and a round queued by hand don't.

A PR carrying a label in `stepBackSkip` steps back on none of these. The label is read from the PR's `labels`, on GitHub and Gitea. While the label is on, the follower records `pr_waiting` (`on: "label"`) once per head and round. It records it once more (`label-off`) on the first read after the label comes off, so the count starts there.

The gate's step-back (labelled `ticket:<id>`) parks its ticket in backlog, waiting on it. The lead's briefing lists what waits. Closing the step-back by any path is its decision (`setStatus`):

- Accepted (done): the ticket goes back to `todo` with the step-back's page in its handoff. `--brief` rewrites the ticket's brief.
- Rejected (the step-back is cancelled) or cancelled: the ticket goes back with the reason.

Its review rounds then count from zero. The invariant `stepback-decided-releases` flags a closed step-back whose ticket still waits.

A PR's step-back (labelled `pr:<key>`) closes the same way, accepted or rejected. The follower's rounds then resume, with the step-back's page (or the reason) in the PR's own ticket's handoff for the next round. Accepting it with `--brief` queues the PR's next round on that brief (`acceptWithRound`, src/prs/accept.ts), never the read-only step-back itself. The invariant `decided-stepback-closes` flags a decided step-back that went back on the queue.

A shepherded PR whose head has nothing beyond its base gets neither rounds nor a step-back. That's when the forge's `changedFiles` is 0. A round the follower queued and no worker ran goes back to backlog. The person is asked once per head whether to close the PR (`pr-close:<key>|<head>`). When that ask is answered "Close it", the follower closes the PR on its next read (`closesAnswered`). A forge refusal is `pr_close_failed`: news for the lead, and not tried again.

A PR settles (`pr_settled`, the lead's "ready" news) at most once per head and state. Mergeability the forge is still working out (UNKNOWN) leaves a settled PR as it was. GitHub resets every open PR to that after a push to the base. The same goes for a conflict or a base it's behind: while mergeability is unknown on the same head, those findings stand. A round queued for them keeps its place and its brief, and an ask about them isn't withdrawn (`test/incidents/rebase-lost-to-unknown.ts`).

An escalated finding gets one more round only when "Try once more" is chosen. An answer in words alone is the lead's to act on.

**Reads after Radar's own writes.** A reply, a resolved thread, a comment or a review clears the PR's fingerprint (`rereadAfterWrite`). So the PR's next read is a full one. The forge doesn't move what the cheap read compares for all of these writes: GitHub leaves `updatedAt` alone when a thread is resolved. And the stage and waiting text must show the write.

**Which checks fail.** A check's newest run on the head decides (`checksOf`). A re-run that passed clears an earlier failure. A newest run that's cancelled or still queued is pending. GitHub lists 100 checks a request, and a full read asks for the rest, up to `PAGES` pages (1,000 checks). Review threads are paged the same way. Each failure is then asked about by itself (`explain`): the step it failed at, what GitHub noted on it, and its summary. Only when some still couldn't be read (`moreChecks`) does a failure show from the overall state alone (`check:*`). `radar pr rerun` then re-runs every failed workflow run on the head (`rerunFailed`'s `beyondSha`).

The person can leave checks red in a repo (`repos.ignore_checks`, names with `*`). The person sets the list, or the lead does when the person asks. Workers can't. On each read those checks are marked `ignored` (`leftRed`), and they don't count as failing (`fails`). They start no round, step-back or ask, and they don't block the stage or the base build. Changing the list re-reads the repo's PRs.

A failing check can fail upstream (`failingUpstream`, `src/prs/upstream.ts`). That means it also fails in one of two places:

- the base's latest settled build, from merged PRs' `base_build`
- `UPSTREAM_PEERS` (3) other open PRs into the same base, as last read

Such a check is unworked (`Actionable.upstream`): no round, step-back or ask. The PR waits "on a fix there" (`test/incidents/check-fails-upstream.ts`). A later green base build makes it work again.

A thread Radar answered isn't work again until someone other than a bot follows up.

**The stuck detector** (`src/policy/stuck.ts`). Every tool call passes the policy hook, so repetition is seen as it happens. Two patterns count, with thresholds from OpenHands: the same call four times with no edit between, or the same call refused twice. The first time, the call is refused with a message to change approach or hand back with `--outcome propose`. The second time in a run, Radar stops it and requeues it clean, with a summary of where it got stuck.

**Other reviewers.** A bot (CodeRabbit and the like) is read once per PR, and its findings are verified like any other. A missing bot review never blocks. A person's comment always gets a reply, a won't-fix with its reason. Their requested changes come before any bot's.

**Learning** (`src/review/learn.ts`). A class of mistake the gate confirms on two or more tickets within a month becomes a candidate rule. The person accepts or retires it. When recent tickets keep ending `already-done` or `propose`, the lead's briefing says so. A rule can be broken on purpose, with a reason (`radar rule depart <id> --why`). The lead hears it, and a rule broken three times in a month is flagged for rewording. Guardrails aren't rules, and are never routed around. They're the policy engine's refusals and what's the person's to approve.

**Hand-back as a PR** (`src/tasks/pr-draft.ts`). The worker writes the pull request before the code, beside the ticket's context file. It follows the repo's conventions, and keeps the PR true as the work changes. The inbox shows it as the forge will: title, body, commits, diffstat, the review summary and its base. "Open the PR" publishes exactly that. Commits are clean before hand-back: no WIP commits, conventional messages, rebased, and the repo's checks green. Notes for the person stay in the handoff, out of the PR. Opening and pushing run as jobs, so the page never blocks.

**What's measured** (the Activity page, `radar metrics`). Per role and kind of ticket:

- cost, rounds and restarts
- repeat findings, the resolution rate and the verifier's rejection rate
- step-backs, and proposals with how many were rejected
- time from ready to green

## The review gate (src/review/gate.ts)

A worker's code doesn't reach the person until it's reviewed. When a coder hands back, two things happen:

- **Two reviewers** on different models review the diff against the base. They're blind to how it was made and to each other (`reviewTwice`). They're the first two of the code-reviewer's routes that can run. A blocked or failed route gives its place to the next on a different model (harness and model, ignoring connection and effort). One exception: a model whose run stopped because its connection was down (a limit or cap hit mid-review) may still review on another connection. Codex reviews when it's in that list, like any harness.
- **A verifier** checks every finding against the code.

When fewer than two reviewers ran, the `gate` event says so (`reviewers`, `alone`), and so does the review's `review_runs` note. When none could run, nothing passes. The gate is `unreviewed`, and the ticket goes to review saying so, with nothing pushed or landed. The head isn't recorded as reviewed, so its next hand-back is reviewed (invariant `pass-needs-a-reviewer`).

Only verified correctness or security findings block. They go back to the worker as a round. The rest is advisory, in the handoff. A blocked third review, or a finding back where a round fixed it, becomes a **step-back**: a read-only pass that proposes what to do instead.

Reviewers get the ticket's whole brief, so a scope note anywhere in it reaches them. They also get every earlier finding, with what the worker decided about it (fixed, refuted, filed, duplicate) and why. A finding can come back at the same place as one filed elsewhere or marked a duplicate. It stops blocking only when the verifier, shown the earlier decision, says it's the same claim. It's then recorded as advisory, with that decision as its reason. Anything else blocks as before, a refuted one included. If the verifier still confirms it, the step-back decides. The base is the remote's copy, unless the local branch has all of it and more (a local trunk), or there's no remote.

## Pull requests (src/prs/, src/forge/)

The PR follower polls once a minute. It does a light read of every open PR, and full reads only for PRs that changed.

On GitHub every read is paged or batched (`src/forge/github/github.ts`). The searches page by cursor. The followed PRs they didn't return are read in batches, and so are mergeability and full reads. A batch that GitHub's gateway drops after its ten seconds (a 502 or 504) is read again in halves (`inBatches`). A full read never carries mergeability on GitHub, so the poll's is put on it before it's stored (`test/incidents/mergeability-dropped.ts`).

What counts as changed is the light read's `fingerprint`. It includes how many checks are in each state and how many threads are open. A check can finish, or a thread be resolved, without moving the PR's overall state or its `updatedAt` (`test/incidents/check-finished-unseen.ts`). A full read lists the checks and says which ones the base requires (`Check.required`). Where the base requires some, only those hold up a merge (`canMerge`, `prStage`). `lastPoll` (`src/data/queries/prs.ts`) says when the last read was and why the latest try failed.

The read runs in a process of its own (`radar pr follow`, `src/prs/follow.ts`). The conductor starts one when a read is due (`PrWatcher`) and never waits on it, so work starts while a git host is slow or down. The read records how it went (`pr-poll`), and that record sets the pace of the next one.

 From each stored read, `prStage` sorts a PR into ready, approved_blocked, feedback, needs_review or other. These are the PRs page's tabs and the `stage` field.

The follower follows Radar's own PRs, ones handed to it (`radar pr adopt`), and ones where the person's review is requested. A PR's kind (`ours` or `review`) is stored, and a read never changes it. GitHub's lists (Radar's own branches, review requests) decide the kind only for a PR Radar hasn't seen. Only `radar pr adopt` and `radar pr drop` move one between kinds. So an adopted PR that also asks for the person's review is worked on, never reviewed. `radar pr review` on it says to drop it to have it reviewed. A PR can be tied to a ticket of the other kind, such as a review ticket on a PR Radar works on. The PR lets that ticket go before the read decides (`pr_ticket_untied`), and a ticket still queued goes to the backlog (`test/incidents/adopted-pr-review-asked.ts`).

- **Nothing internal goes out** (`src/forge/outbound.ts`, docs/plans/trackers.md). Radar's ids (`rd-…`, `ask-…`, `f-…`) are refused in everything sent to a forge. The check sits where everything passes. In the router, it covers PR titles and bodies on open and edit, replies, comments and reviews. In `forgePush`, it covers a new branch's name and the messages of commits on no remote branch. For a branch already there, it skips commits with an equivalent patch on it, so a rebase of old commits passes. Commits authored before the check began (`checkedSince`) aren't judged, so history built up before it still pushes. Branch names are title words with `-2`, `-3` when taken (`branchName`), never the id. A stacked PR's body names its parent by number (`stackedBody`). A trunk's PR lists its work by title.
- **Screenshots and recordings** (`src/forge/media.ts`). Agents link local media files in ordinary markdown. Radar checks each linked file before a PR's body (on open and edit), a reply, a comment or a posted review goes out. It checks the file by its bytes: PNG, JPEG, GIF, WebP, MP4, MOV or WebM, at most `MEDIA_MAX_BYTES`. The forge hosts the file on the repo's `radar-media` branch (`Forge.attach`, one commit per file, named by its content's hash), and the link is rewritten. One bad file sends nothing. A review drafted for the person keeps copies in `<home>/context/media/` (`stageReview`) and uploads only when it's posted. A worker's draft links files in `<home>/context/<ticket>.media/`, and the hand-back refuses a draft whose media can't go out.
- **Forges** (`src/forge/`). The follower, the shepherd and the review rounds talk to one `Forge` interface (`forge.ts`). Through it they poll, read mergeability, do full reads and read one PR's state. They reply, resolve, comment, review and re-run failed CI. They find, open, edit, close and ready a PR, and host a file (`attach`). Each forge declares what it can do (`caps`), and callers branch on those, never on a forge's name.
- **Forge adapters.** Each forge is one adapter in its own folder (`ForgeAdapter`, `adapter.ts`), listed in `ADAPTERS` (`registry.ts`). An adapter says what it's called and how it's reached (a vault token or its CLI's login). It says which hosts it serves with no entry, whether Radar follows its PRs, and its webhook events. Core asks the adapter and never compares a kind (`test/forge-contract.test.ts`). How to write one is in `src/forge/README.md`. The adapters are GitHub, Forgejo and Gitea, and GitLab. GitHub goes through `gh` (`src/forge/github/`). It covers github.com, Enterprise hosts gh is logged in to, and a chosen gh account per host or per owner. Forgejo and Gitea go over their REST API (`src/forge/gitea/`), through `curl` with the token on stdin, checked live against Forgejo 17. GitLab (`src/forge/gitlab/`) is recognised but not followed yet.
- **The router** (`router.ts`) finds each repo's forge from its remote and the connected hosts (`hosts.ts`, config `forges`, `radar forge`). It asks each forge only about its own repos and merges what they say. It prefixes another forge's ids (`host@id`) so actions route back. github.com's default account keeps its ids, so existing PR rows work unchanged. A forge that can't be read leaves the others' results.
- **Forgejo and Gitea.** Threads are review comments grouped by file and line. A reply is a comment review at the same place. Forgejo has no resolve endpoint, so Radar replies with a marker and reads it back as resolved. Drafts are a `WIP:` title prefix. Checks are commit statuses. Failed Actions jobs re-run by id, found from the run number in the status link. GitLab is next.
- **Webhooks** (`hooks.ts`). Once a host has one (`radar forge hook`), the conductor listens on `hookPort`. It's plain HTTP, because a host on the LAN can't trust the hub's certificate. A delivery counts only with the host's signature (X-Forgejo/Gitea-Signature, X-Hub-Signature-256, X-Gitlab-Token). It makes `PrWatcher.soon()` start a read within two seconds. Polling stays the source of truth.

- **Which forge a repo is on** (`src/forge/remote.ts`, `hosts.ts`). Radar works it out the way git and ssh see it, never from the URL's text. It starts from the URL git uses (`git remote get-url`, which applies `insteadOf`), parsed in any form git takes. For ssh, it takes the real host from `ssh -G`. So a profile alias like `git@github.com-personal:org/repo.git`, with `HostName github.com` in ~/.ssh/config, is github.com. Then it looks for the host you connected for it, or an adapter that knows the host unasked (github.com, and the hosts the GitHub CLI is logged in to). `radar doctor` says for each repo where its remote resolves and whether its PRs can be followed.
- **Commit identity.** Radar's checkouts are worktrees of your clone, so your `includeIf` rules (by `gitdir:` or by `hasconfig:remote.*.url:`) apply in them as in the clone. A worker machine's copy points at the hub and lives elsewhere. So the hub sends the clone's resolved `user.name` and `user.email` with each assignment.

- **Rounds.** A PR that needs work (a failing check, a conflict, an unresolved review thread, requested changes) gets a round on its own ticket and branch. A round counts only when a worker ran it (`pr_round`), never when it's queued or refreshed.
- **Round guidance** (`src/prs/guidance.ts`, table `round_guidance`). Guidance is what the lead or the person writes for a PR's rounds. It's its own record, apart from Radar's read. They write it with `radar pr round --brief`, or as text in a round ticket's brief outside the read's `radar:round` markers. Radar's note of earlier work on a new round ticket is guidance too. Every round brief is written afresh by `roundBrief`: the guidance still waiting, oldest first, then the read between markers. So writing the read never drops guidance. Text found outside the markers that isn't guidance yet is recorded as guidance by the last editor of the brief (`pr_guidance`). The brief a ticket had before its first round is the work it was filed for, not guidance (`roundBriefOf`). Waiting guidance that an edit of the brief took out is withdrawn (`pr_guidance_withdrawn`). A round a model runs and hands back without an error uses up what was waiting (`pr_guidance_used` by `<ticket>#<epoch>`, `roundRan`). Three kinds of run leave it waiting: a failed run, one where the agent was down, and one that went back to the queue instead of to review or done (`radar done --status todo`). A script role's round (a workflow's rebase) also leaves it waiting. When that round hands back on an open PR, the round is queued again at once, as a hand round. Its `pr_round_queued` has `guidance: true` and `by` the guidance's author. `scriptRanLast` then gives the next run to a model. Used guidance stays in the ticket's brief until the next brief is written, so a step-back filed meanwhile still reads it. While guidance waits, a round the follower queued isn't sent back to the backlog for want of findings. The invariant `round-guidance-reaches-a-model` checks that only a model's handed-back round uses guidance.
- **What starts a round** (`prShepherdOn`, and `prs.shepherd_on` per PR, where null follows the setting). There are three triggers, each a set of finding kinds (`triggerOf`): `reviews` (thread, review), `checks` (check) and `conflicts` (conflict, behind). Only findings of a PR's triggers go to its rounds, its step-back triggers and its escalations. The rest are kept in the read's `unworked`, shown on the PRs page and in `radar pr show`, and spend nothing. A round the follower queued that no worker ran goes back to the backlog when nothing of its triggers is left. `radar pr shepherd on <pr> --on reviews,checks` and the PRs page's checkboxes set a PR's own list.
- **Escalation and step-backs.** Findings that two rounds don't clear go to the lead, in one ask per PR per read (`escalate`, `for: lead`). After `askLeadMs` they go on to the person. There are none while a step-back on the PR is open, and switching shepherding off withdraws them. Rounds that don't converge file a step-back. A round the lead queues by hand (`radar pr round`) keeps its brief as round guidance, and Radar's later reads go under it between markers. It's the lead's own call, so it doesn't count toward a step-back (its `pr_round` carries `hand`), nor as a round on the findings. A step-back's count starts over at the step-back, its decision, or its cancelling. A cancelled one isn't refiled for the same rounds.
- **What's actionable** (`actionable`, src/prs/findings.ts). One function says what on a PR a round could act on. Both the follower (what a round is queued for) and the step-back count (which rounds are "not converging") use it. The round's items are the PR's open findings of its triggers. A review is never an item once a round has worked its words. That means a round ran on them, nothing set them aside, and the head moved since the review. There are none while the PR is in its base's merge queue (the forge's `queued`), because a push would take it out. The function also names what a calm PR **awaits**. It's `rereview` when every reviewer whose latest verdict requests changes has them all addressed, and none is a bot. Addressed means their threads are resolved, outdated or answered, and their review's words worked (`reviewWaits`). It's `merge-queue` while the PR is in the merge queue. A PR that awaits one of these is settled (`prStates`: `awaiting-rereview`, `merge-queue`). The follower records `pr_waiting` once per wait, with the reviews it waits on or the queued head. A conflict or a failing check is still a round's. So is the queue taking the PR out (`dequeued` on the read, `queueRejected`): a finding of kind `queue` while the PR is out of the queue on the head it tested and the reason was a failed merge-group check (a `checks` trigger) or a conflict (a `conflicts` trigger). Its fingerprint is the reason and the failing checks' names, so the same removal after the PR went back in is the finding coming back; the step-back counts rounds on it across waits in the queue (`stepBackSince(…, {queue: false})`). It keeps the PR from `canMerge` and `ready` (`prStates`: `dequeued`).
- **Re-requesting a review** (src/prs/rerequest.ts). On a read with no round queued or running, the follower asks people to review again. It asks each person whose requested changes are all addressed, through `Forge.requestReview`. That's optional, and a forge without it can't. It posts one comment listing what became of each of their threads and the commits since their review (`pr_rerequested`, news for the lead). It does this only on our own PRs, with `prPowers` `push-reply` and `prRerequest` on. It never asks a bot, and asks once per (reviewer, review). It's done for that review once a re-request or a refusal is recorded (`pr_rerequest_failed`, news, not retried), or once the forge lists them as requested. `radar pr rerequest [<pr>] [<login>]` does it by hand (`by` on the event). The step-back count starts over at each `pr_waiting`. Rounds from before the PR waited only on people or the queue aren't failing, and the invariant `stepback-not-waiting-on-people` flags a step-back that counted them.
- **PRs nobody is reviewing** (src/prs/unreviewed.ts). With `prUnreviewed` at `request`, the watcher asks the forge for other people's open PRs after each read (`Forge.othersPrs`, optional). It requests the person's review (`Forge.requestReview`) on each one `whyNot` lets through. `whyNot` lets a PR through only if no person was asked by name or has reviewed it. Apps and teams don't count. The PR must also be ready, not a bot's, and by an author with standing in the repo, because a `pr-reviewer` runs the PR's code here. The watcher asks only on PRs opened since the setting was switched on (at most `RECENT_MS`), after `SETTLE_MS`, and once ever per PR. It records `pr_review_requested`, or `pr_review_request_failed` when refused, and both are news. The next read finds the request and drafts the review as for any other. It runs beside `syncPrs` (`askForReviews`), not in it, because a dry run drives `syncPrs` against the real forge. `radar pr request-review [<pr>]` lists them, or asks by hand under the same `whyNot` (the lead's or the person's, with `by` on the event). With a login, it requests that person's review on any open PR, within `prPowers`.
- **Merge order** (src/prs/order.ts, `radar pr order`). It works from the last read of the PRs into a base, and those stacked on one of them, with no forge request. `canMerge` PRs are ready, `needs_review` ones need approval, and the rest are blocked with why. The ready ones are test-merged one after another onto the fetched base plus what's in its merge queue. This uses `git merge-tree --write-tree` and `commit-tree` in the clone's object store, with unreferenced objects and remote-tracking refs only, and no checkout. So a conflict is a real one. A PR that merges onto the base but not onto the result so far needs a rebase after the PRs it conflicts with.
- **Dropping an adopted PR** (`dropPr`). It becomes a `review` PR again, with no ticket and a full next read, so a standing request for the person's review is reviewed. Its queued round is cancelled (`pr_dropped`).
- **A round that finds nothing left.** A round that ends `already-done` goes to the lead as a proposal. While it (or a `propose`) waits, the follower queues no round on the PR at all, new findings included. The next read after the decision decides on them. The findings that round was handed are set aside (`pr_items.disposition` `already-done`, event `pr_already_done`). So no follower round re-hands them, even after the lead accepts. A new head or a new comment is a new finding, and rejecting the case puts them back. Shepherding stays on. The invariant `already-done-not-rerun` flags a follower round that re-hands one, or any follower round on a merged PR.
- **Superseded** (`src/prs/superseded.ts`). Radar finds a superseded PR in two ways. A round's brief says to hand back `already-done` with `superseded by <PR or sha>` when the change is already on the base. And at a shepherd round's own hand-back (`handBack`), the PR's head is test-merged onto its base (`git merge-tree --write-tree`). That happens in the checkout the worker holds, never in a checkout made for it. The same tree as the base means it adds nothing. Either way, the person is asked once per head whether to close it (`pr-close:<key>|<head>`). That's the same ask as for a PR with nothing beyond its base. `pr_superseded` is news to the lead, and no round runs while any `pr-close` ask on the PR is open.
- **The base build of a merge** (`followBaseBuilds`). A shepherded PR seen merged waits on the build of its merge commit on the base (`prs.base_build`, read each sync, `Forge.mergeBuild`). The build is every check on the commit and every workflow run a push or the merge queue started on it (`buildChecks`). So it isn't green while a run still has jobs to start, or once one was cancelled (`test/incidents/base-build-called-green-early.ts`). Until then its own ticket stays in review and isn't a leftover. A queued round goes to the backlog and never starts. Green: the ticket is done. Red: the ticket goes to the backlog assigned to the lead, naming the failing checks and the commit, and `pr_base_build` is news. When the PR has no ticket open, one is filed for the lead. A build can fail only because of the runner (`Check.infra`, set by the forge adapter). On GitHub that's a startup failure, a lost runner, or a failed checkout or setup step. A build whose every failure is the runner's is run again once per merge commit where the forge can (`rerunFailed`, `pr_base_build_rerun`, `BaseBuild.rerun`), and waited on. Failing again is red, and the lead's note says it was run again (`test/incidents/base-build-runner-checkout.ts`). If nothing passed or failed within `BASE_BUILD_WAIT_MS` (24h), because no checks reported or they're still running, the ticket is done, saying so. Radar never switches shepherding off.
- **Merged or closed** (`src/prs/closeout.ts`). Every read runs the close-out for every merged or closed PR Radar knows, from the database alone. So it doesn't matter which path brought the PR there: a read that saw it close, one that failed half-way, or `radar pr close`. The close-out closes what the PR holds open. The work that is the PR (its own ticket, tickets on its head branch) is done when it merged, and cancelled when it closed. A shepherded PR's own ticket is done once its base build settles. Its step-backs and Radar's reviews of it are cancelled, saying why. Open asks about it are withdrawn: `pr-escalation:<key>…`, `pr-close:<key>…`, `review-draft:<key>`, or asks on those tickets. A ticket in progress finishes first and is closed by the next read. Follow-ups (related to, or discovered from, its ticket) stay. `pr_closed` is recorded once per head, with what closed. The invariant `merged-pr-leaves-nothing-open` flags anything left.
- **Before work tied to a PR starts** (`prGoneBeforeStart`). Just before it claims, on every machine path, the conductor reads the state of the PR a ticket is tied to, with one request (`Forge.prState`). That PR is the ticket's own PR, a step-back's `pr:<key>`, an open PR whose head is the ticket's branch, or the PR whose head is its base. If it's merged or closed, no worker starts and no attempt is spent. The PR is closed out, and the ticket goes to the backlog, assigned to the lead, saying why (`pr_gone_before_start`, news to the lead). A ticket the lead queues again after that starts. A read that fails starts the work anyway, and is logged.
- **Acting on a PR** (`freshPr`, `acting` in `src/cli/commands/pr/shared.ts`). Every `radar pr` command that acts on a PR reads its state first, with one request (`Forge.prState`). Those commands are round, comment, reply, resolve, review, edit, label, ready, rerun, close, skip, push-rebased and push-fast-forward. If the PR merged or closed since the last read, the row is updated, the PR closed out, and the command refused saying so. A read that fails acts on the last read and logs `pr.state_failed`. `radar pr show` never calls the host. Each line from the read says how old it is, and a PR that's gone says so before its last open read. `test/prs.test.ts` checks that every acting command goes through `acting` or `fresh`.
- **The shepherd switch** (`prs.shepherd`). When it's off, a PR isn't followed. It's still read and shown ("not followed" on the PRs page and in `radar pr list`), but nothing is spent on it and nothing about it is said. That means no rounds, step-backs, escalations, asks or review drafts, and no "ready to merge" news. There's no news when it merges (its `pr_closed` is marked `followed: false`) or when its ticket holds up a chain. A queued round goes back to the backlog. Its ticket closes once its work is handed back (`closeUnfollowedHandBack`), at a hand-back or when it's switched off with the work already handed back. A proposal stays for the lead. A stored off survives every read, and survives `radar pr create` finding the PR already open. New PRs start at a setting by kind. `prShepherd` covers ours (opened or adopted), which get rounds of fixes. `prReviews` covers ones asking the person's review, which get a drafted review. A config from before `prReviews` keeps what `prShepherd` chose for both. The PRs page and `radar pr shepherd on|off <pr>… | --all` change it.

## Logging (src/lib/log.ts)

Every process writes JSON lines to `logs/<proc>.jsonl` with fixed core fields:

- `ts`, `level`, `proc`, `pid`
- `event`, a dotted name such as `pool.lease`, `deps.skip` or `conductor.reap`
- `msg`
- flat context fields: `task`, `repo`, `slot`, `epoch`, `ms` and so on

It also prints a readable line to stderr, so each tab is its own live log. `radar logs` merges and filters all of them. Logs rotate at 10 MB, keeping 3 files.

The field names are meant to map onto OpenTelemetry later (`task` becomes a span attribute, `ms` a duration) without renaming anything.

## The usage ledger (src/usage/)

The ledger records where tokens and time go, in more detail than the per-run `usage` row. That row keeps its cost, for holds and spending caps. The ledger is three tables, numbers only:

- `run_context`: each run's compiled starting context, one row per section, written where the context is compiled (`startInfo` for a worker, `runRole` for a one-shot).
- `requests`: one row per model request.
- `tool_runs`: one row per tool call.

`requests` and `tool_runs` come from **what the harness reports** after the run (`Harness.ledger`), not its stream. Which report is read follows its adapter's `telemetry` declaration (`src/harness/README.md`, "Telemetry"):

- **Claude Code**: its transcript (`src/harness/claude/transcript.ts`), completed by its OpenTelemetry events. The stream reports each request's output from its first chunk and skips some subagent requests. The OpenTelemetry events add the model calls a tool makes itself (WebSearch's), by request id.
- **Codex**: its OpenTelemetry events. Its runs are `--ephemeral`, with no rollout.
- **pi**: Radar's pi extension (`defaults/harness/pi/radar-usage.ts`), which reports requests, tool calls, compactions and cache refreshes. Without it, pi's session file.
- **Grok Build**: its per-turn `usage.json`. That gives one row per turn, grain `turn`, with its window the turn's average.

OpenTelemetry is received by `radar telemetry-sink` (`src/harness/telemetry-sink.ts`), which runs the harness with its OpenTelemetry pointed at a local port. Every source is filed per session under `<home>/telemetry/` in one shape (`src/harness/telemetry.ts`), and removed after two weeks. A request made by something other than the agent's own turn carries `via` (`web_search_tool`, `compaction`, `cache_warm`).

**Every run reaches the ledger.** A run whose report couldn't be read gets one row of grain `summary` from its `usage` row (`recordRunSummary`, written by `recordUsage`). That row holds its totals by class, its time and every tag, with `usage_id` linking its cost. Its kind stays the run's. A report that arrives after it replaces it. The conductor's catch-up (`catchUpSummaries`, with the lead's fold) adds any run still missing, older runs included. It reads a harness's report by session where the harness keeps one. Every row names its `harness`. A worker folds its transcript where it ran and sends the rows through the worker API (`usage`), so worker machines count the same. One-shots get a session id so their transcript exists.

Each request also has its window by category (`c_system … c_answers`, ≈) and its output's reasoning and call-argument parts (`o_reasoning`, `o_calls`). `src/usage/categories.ts` works these out at write time, from the fold's per-part estimates and the run's `run_context` sections, scaled to the request's exact size.

Radar's own session (the lead) has no run to end, so `foldLead` (`src/usage/lead.ts`) reads its transcript while it goes. The conductor runs it every two minutes, and `radar usage` runs it before reporting. It adds only settled requests not yet recorded (by session and start time), tagged role and kind `lead`. Every start of `radar lead` (the first, a fallback, a switch) writes the `lead-session` note the fold reads (`recordLeadStart` in `src/lead/sessions.ts`). A harness with no session log is read through its `ledger()` by the session's id. Grok Build takes Radar's id (`--session-id`). A harness is read the same way when Radar can't find its log by its id but keeps its telemetry under it. That's Codex's interactive app, run under the sink with `--key`. Kind `lead` is only Radar's own session. A one-shot run as the lead's role (an inbox question) is `oneshot`. The same fold also stamps Radar's sessions that were folded before their notes carried a configuration (`backfillLeadRoutes`). It uses the configuration their note, or a `lead_switched` away from them, names, and leaves the rest empty.

**Unattributed.** A tag Radar can't pin is stored NULL, never a stand-in. Insights and `radar usage --by` show it as Unattributed (`(unattributed)` as a key and a filter). Insights leads with the fraction of tokens with no role, configuration or model, by field. A stream is General for a ticket's run no stream matches, and Unattributed with no ticket. Views read fresh tokens (input + cache writes + output) and cache reads as separate measures. The ledger covers every run and Radar's sessions from the later of the first run's start and the first lead-session note (`ledgerCoverage`). A window that reaches back before that starts there and says so.

Every row is tagged when it's written, by one function, `usageTags`. The tags are ticket, epic, stream, repo, role, configuration, connection, model, effort, machine, PR and kind. So history keeps the truth of the moment, and every filter is an indexed `WHERE`. A session is recorded once. `radar usage --by` and `/api/insights/usage` read the ledger (`src/usage/report.ts`). `/api/insights?scope=…&since=…` (`src/usage/insights.ts`) folds it, with `run_context` and the event log, into one shape for any scope. That shape has totals, the composition ≈, timing, by day, rankings, waste, and a single run's requests, markers and timing strip. The web UI's Insights page, ticket page and stream page all draw it. `radar usage --by waste` reads the same waste fold.

Two invariants guard the ledger:

- `usage-complete` checks each run on a harness that keeps a ledger (`Harness.ledger`, which Claude Code and Grok Build keep). The run's `usage` row names its session, and requests from its report add up to at least 99% of its tokens. Summary rows don't count. This catches an adapter that stops reporting.
- `usage-attributed` checks, per day and harness, that the ledger holds at least 99% of the tokens the runs' `usage` rows report. No row is kind `lead` without a lead-session note for its session. Every `lead_switched` is followed by a note of the session it started.

## Decisions

| Decision | Why |
|---|---|
| A small core plus modules, joined by extension points | Each feature can be taken out, tested and reasoned about alone, and later shipped as a package. A feature that isn't there costs nothing and breaks nothing. `pnpm check:removable` proves it for every module on every change |
| Harnesses are adapters in one registry, declaring what they support | Radar decides by capability (can it stop a tool call? steer? report cost?), never by a harness's name, so a new harness is one module (`src/harness/registry.ts`) |
| Radar's hook is the boundary for code-changing roles on every harness. A harness's own sandbox is a second wall where it fits | Codex's workspace sandbox keeps `.git` read-only, so a worker couldn't commit. The one that tried wrote onto `main` through the clone. Code-changing roles run unsandboxed on all three harnesses, and the policy refuses commands that point git elsewhere. Read-only roles keep Codex's read-only sandbox. The hook fails closed (`hookCommand`): if Radar can't run, it exits 2, which blocks. It reads commands as the shell will (`src/policy/shell.ts`). That covers variables set in the command, quotes and escapes, `cd`, redirections, wildcards, symlinks, and case on macOS. It holds shell commands to the same places the Write tool may write. Text a command carries is data (`src/policy/text.ts`). That's a Radar command's free-text arguments, as each command declares them (`text` on its definition, which a test holds to what `radar help` shows quoted). It's also the value of a prose flag in any program (`--why`, `--body`, `-m`), and a heredoc fed to `cat`, `tee` or Radar. Only what the shell runs inside them is still judged: `$(…)`, backticks outside single quotes, and text piped into a shell. Git is judged by what each command changes (`src/policy/git.ts`). A role that doesn't commit never moves HEAD or a branch. A read-only role also never changes its working tree or index. Reads such as `merge-base`, `fetch` and `stash list` are fine for both. It's still a guardrail that reads text, not a sandbox: a script an agent writes and then runs isn't read. |
| TypeScript 7 on Node 26 LTS, one runtime dependency (TypeBox) | Node runs TypeScript directly and ships SQLite (`node:sqlite`) and Temporal, so a clone runs with no build and no native addons. Time is Temporal throughout (`src/lib/time.ts`), and the database stores epoch milliseconds. `pnpm build` emits `dist/` for publishing, because Node won't run TypeScript inside `node_modules`. The repo is a pnpm workspace, ready for plugin packages. |
| All SQL in one data layer, with TypeBox contracts | A table written from a dozen modules can't be reasoned about or moved. A worker machine's copy, or another engine later, needs one seam. TypeBox is the one runtime dependency because a schema that is also a type lets a test hold each contract to its live table. Hand-written types drift silently. TypeBox has no dependencies of its own. |
| SQLite state table + append-only event log | Fast queries for the queue and the UI, plus a full history. Pure event sourcing adds projection machinery a single-machine tool doesn't need. Beads' experience was that syncing SQLite with JSONL "proved too fragile" for multiple agents, so there's one store, not two. |
| Short random ids (`rd-xxxxxx`) | Collision-checked, easy to type, and safe across branches. |
| Herdr instead of launchd/daemons | Every process is a visible tab you can read, stop and restart. Nothing runs that you can't see. |
| Worktrees of your own clone | They share one object store, and `git worktree list` in your repo shows exactly what Radar has. |
