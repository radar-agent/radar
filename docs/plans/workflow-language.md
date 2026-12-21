# Plan: the workflow language

Radar's work should run on workflows its users and its lead can shape completely: the development loop itself (build, check, review, PR rounds, step-backs, landing), flows that start from outside events (a new Intercom conversation, a webhook, a schedule), and workflows that use no model at all (events, scripts and plugin calls). A workflow is a graph of typed nodes, like a node-based workflow manager or Unreal's Blueprints: each kind of node has its own inputs, outputs and ways it can end, and a plugin can add new kinds of node that agents can use the moment it's installed.

The lead is the main author. It builds workflows, measures each one against the goal it was made for, finds which nodes run well and which don't, and changes the right ones; every version is kept, so it can roll back or run an experiment between two. The language is designed for that reader first: a format an agent can check before it runs, a catalog it can search, a compact view it can read, small edits it can make, and numbers per node it can act on. The visual editor is for the person to see and adjust the same thing.

This plan fixes the language now, before building on it, because a workflow format is hard to change once workflows exist. It draws on what forced breaking changes in other systems (section 2) and keeps every growth path inside the format (section 12).

## 1. What's here today, and what's missing

What exists (`docs/ARCHITECTURE.md`, "Stages and workflows"; `docs/site/automation/flows.mdx`):

- **Workflows** (`src/workflows/`): rules choosing the role for each stage per stream and repo, versioned, lockable, measured per stage.
- **Flows** (`src/flows/`): steps that file a ticket, run a flow, run branches or ask, leaving by the state their work ended in; templates, inputs and outputs, triggers on a schedule or an event in Radar's own log, timeouts, retries, visit caps, versions pinned per run.
- **Experiments** (`src/evals/`): a challenger role on a stage's runs, applied as an improvement when it wins.

What's missing, and what this plan adds:

1. **The development loop is code, not a graph.** Hand-back, the review gate, PR rounds, step-backs, escalation and landing are written in `src/conductor/worker.ts`, `src/review/gate.ts` and `src/prs/`. A stage's `next` edges only describe them. Their decisions are constants: three rounds before a step-back, two reviewers, blocking only on correctness and security, and about twenty more.
2. **No typed ports.** A flow's edges are state names matched by polling, and values pass as text templates and handoffs.
3. **No outside events.** Triggers read Radar's own event log, whose 259 kinds have no schemas.
4. **No new kinds of node.** A step is a ticket, a flow, branches or a question; a plugin ships no code, so a new kind of step means changing Radar.
5. **No numbers per flow or per step**, no restore, and agents learn flows from one line of guidance and the validator's errors.

## 2. What other systems taught

Four bodies of work went into this design: node-graph tools (Unreal Blueprints and Material graphs, Houdini, ComfyUI, n8n, Node-RED, Dify, Langflow, Flowise, Windmill, xyflow), workflow languages (CNCF Serverless Workflow 1.x, AWS Step Functions, Temporal, Argo, Kestra, Inngest, DBOS, BPMN 2.0 and the workflow patterns of Russell, ter Hofstede and van der Aalst), research on agents building and tuning workflows (AFlow, ADAS, GPTSwarm, DSPy and GEPA, TextGrad, Trace, Optimas, WorFBench, ComfyBench, MermaidFlow, Who&When, MAST) and the builders that agents use today (n8n's workflow SDK and MCP builder, Zapier Copilot).

**What broke other formats, and the rule each one gives:**

| What happened | Rule |
|---|---|
| ComfyUI stored widget values as a positional array; one new input shifted every saved value and needed a mapping table in its V3 rewrite | Every parameter, input and port is keyed by name, never position |
| n8n keys connections by node name and output index: renaming a node rewrites its wires, reordering outputs breaks them | Nodes have opaque ids that never change or get reused; ports have names |
| Langflow and Flowise copy port types into edge handles; a changed type invalidates edges and needed "update component" passes and a second edge format | Types are never stored on edges: they're always read from the node type |
| Langflow stores each component's source code in the saved flow: drift, size and a code-execution hole | A workflow refers to node types; it never contains their code |
| ComfyUI V1's loose class attributes needed a whole new plugin API; Node-RED added `send`/`done` in 1.0 and every node needed fallbacks | The node-type contract has its own version from the start |
| n8n bolted typed `ai_*` sockets onto a model with one kind of port when agents arrived | The set of port types is open |
| Dify added its format version late and had to guess the dependencies of older documents | The format version and the plugins a workflow needs are in the document from version 1 |
| AWS Step Functions waits up to a year by default; BPMN's general OR-join is still underspecified after a decade | Every wait has a timeout; joins are structured; there's no general OR-join and no goto |

**What works for agents.** n8n's builder found that agents that read the reference first stop guessing syntax and looping on validation errors; its agents search the node catalog, fetch full types for the few they need, validate a node and then the whole workflow, and change an existing workflow with a batch of operations (add a node, connect two) rather than rewriting it. WorFBench found models plan sequences far better than graphs, and worse as graphs grow, so the view an agent reads lists nodes in the order they run and keeps graphs small with sub-workflows. ComfyBench and AFlow found models understand code better than raw graph JSON, and MermaidFlow kept the gain with a declarative graph checked by type, so agents read a compact text view and edit through typed operations, while the stored form stays declarative and checkable. Who&When found models name the failing step of a multi-agent run less than 9% of the time, so blame comes from contracts and replays first and a model's opinion last.

## 3. The model in one page

- A **workflow** is a document with a goal, inputs, and a graph of **nodes**.
- Each node has a **type** from the catalog (`core/agent@1`, `intercom/reply@1`), **params** (its settings), **inputs** (values bound from other nodes, literals or expressions), **outputs** (named, typed values it produces) and **outcomes** (named ways it can end: `done`, `failed`, `bug`, `timed-out`).
- **Edges** go from an outcome to the next node. When a node ends by an outcome, a **token** flows along that outcome's edges and wakes the nodes at the other end. A node with several incoming edges says how it **joins** them: the first to arrive, all of them, or some number.
- **Pure nodes** (a comparison, a format, a merge of two lists) have no outcomes and no edges: they compute an output from their inputs when another node reads it, like a Blueprint pure node or a shader graph node. That's how a node can have many inputs and one output, or one input and many outputs, without turning data into control.
- **Triggers** are nodes with no incoming edge that start a run: an event, a schedule, a webhook, a call from another workflow.
- **Waits** are nodes that pause the run until an event, a time or a person, always with a timeout.
- **Scopes** (a group, a loop, a map over a list, a race) hold a graph of their own, with a timeout, bounds and cancellation for everything inside.
- Every node type is registered in one catalog, by Radar's core, a module, or an installed plugin, with a manifest that says what it does, when to use it, its ports, its side effects and examples. Agents build only from the catalog.
- Every save is an immutable **version**. A run is pinned to the version it started on and the node-type versions in it. An **alias** (`live`) points at one version, or two with weights for an experiment; rolling back moves the alias.
- Every node execution is a durable record, so each node, edge and workflow has numbers: how often it runs, ends each way, costs, takes and fails its contract.

## 4. The document

```json
{
  "radar": "workflow/1",
  "name": "support-triage",
  "title": "A customer conversation, triaged and answered or filed",
  "goal": {
    "about": "Every new conversation gets a correct first answer within an hour; only real bugs become tasks.",
    "metric": { "name": "answered-or-filed", "of": "runs", "where": "end in ['answered', 'filed']", "want": "high", "target": 0.9 },
    "guardrails": [
      { "name": "cost per run", "of": "runs", "measure": "cost", "want": "low", "limit": 0.5 },
      { "name": "reopened", "of": "runs", "where": "outputs.reply.reopened", "want": "low", "limit": 0.1 }
    ]
  },
  "requires": { "plugins": { "intercom": "^1" } },
  "inputs": {},
  "nodes": {
    "new-conversation": {
      "type": "intercom/conversation-opened@1",
      "params": { "inbox": "support" }
    },
    "triage": {
      "type": "core/agent@1",
      "params": { "role": "triager", "brief": "Read the conversation. Decide whether it's a bug, a question or noise, and how bad." },
      "inputs": { "context": { "from": "new-conversation.conversation" } },
      "outputs": { "severity": { "type": "text" }, "summary": { "type": "text" } },
      "outcomes": ["bug", "question", "noise"],
      "after": ["new-conversation.fired"]
    },
    "look-up-data": {
      "type": "postgres/read-query@1",
      "params": { "connection": "prod-readonly", "query": "select * from orders where customer_email = :email limit 20" },
      "inputs": { "email": { "from": "new-conversation.conversation.customer.email" } },
      "after": ["triage.bug", "triage.question"],
      "join": "any"
    },
    "answer": {
      "type": "core/agent@1",
      "params": { "role": "support-writer", "brief": "Answer the customer from what triage and the data show." },
      "inputs": { "triage": { "from": "triage.summary" }, "rows": { "from": "look-up-data.rows" } },
      "outputs": { "reply": { "type": "text" } },
      "after": ["look-up-data.done"]
    },
    "send": {
      "type": "intercom/reply@1",
      "inputs": { "conversation": { "from": "new-conversation.conversation" }, "body": { "from": "answer.reply" } },
      "after": ["answer.done"],
      "policy": { "approve": "person" }
    }
  },
  "ends": { "answered": ["send.sent"], "filed": ["file-fix.filed"], "closed": ["triage.noise"] },
  "ui": { "positions": { "triage": [240, 80] } },
  "ext": {}
}
```

(The example is shortened: `file-fix` and `ask-person` are left out.)

**The envelope.**

- `radar: "workflow/1"` is the format and its major version. Within `1` the format only gains optional fields; a reader keeps fields it doesn't know (and writes them back) so a newer document survives an older editor. A break means `workflow/2`, with a converter, run once on save.
- `name` is the workflow's stable id; `version`, `by`, `at` and `why` are kept by the store, not the document.
- `requires` names the plugins (and, later, the Radar version) a workflow needs, so a missing one is reported by name before anything runs.
- `ui` holds layout only, so moving a box is never a change of meaning, and agents never read it.
- `ext` is for plugins' own data, under their own names, as in OpenAPI's `x-` fields.

**Nodes** are an object keyed by id, so an edit names what it changes and a diff reads cleanly. An id is lowercase letters, digits and dashes, chosen by its author and never reused within a workflow's history: the numbers for `triage` in version 7 and version 12 are the same node's. Renaming keeps the id and changes `title`.

**A node** has:

| Field | What it is |
|---|---|
| `type` | `<namespace>/<name>@<major>` from the catalog: `core/agent@1`, `intercom/reply@1` |
| `title` | optional words for people and agents |
| `params` | its settings, checked against the type's JSON Schema; never wired |
| `inputs` | each named input bound to `{ "from": "<node>.<output>[.<path>]" }`, a literal `{ "value": … }`, or an expression `{ "expr": "…" }` |
| `outputs` | for a type whose outputs the node declares (an agent's): name and type |
| `outcomes` | for a type whose outcomes the node declares (an agent's results) |
| `after` | the outcome ports whose tokens start this node: `"triage.bug"`; a trigger has none |
| `join` | how it combines `after`: `"any"` (default with one or several alternatives), `"all"`, or `{ "n": 2 }` |
| `policy` | `timeout`, `retry` (`max`, `backoff`, `on`), `approve` (person or lead before it runs), `concurrency` |
| `contract` | checks on its outputs, run by code after it ends: `{ "reply": "length(value) > 0" }` |
| `ext` | a plugin's own fields |

**A node lists what starts it.** Every edge is stored once, on the node it leads to, in `after` (as GitHub Actions' `needs` and Argo's `depends`): `"after": ["answer.failed"]` on `ask-person` is the edge from `answer`'s `failed` outcome. A node can be read on its own, which is how agents read it; moving a path is one change on one node; and an outcome nothing lists is easy to find and report. The editor and the numbers derive a stable edge id from the two ends (`triage.bug → look-up-data`).

**Cycles are loops.** The graph at each level has no cycles; anything that repeats (fix and check again, rounds until a PR merges) is a `core/loop` scope with a bound, so every repetition is visible, capped and measured.

**Values.** An input bound by `from` reads another node's output, when that node has run; the checker refuses a `from` that isn't certain to have run on every path to this node, unless the input is optional or has a default (so a missing value is caught on save, never at 2 a.m.). Literals are JSON. Expressions use Radar's own small language (section 7). Large values (a diff, a transcript, a file) pass by reference, a blob id, never inline.

**Ends.** `ends` names the ways a run can finish and which outcome ports reach each. A run that leaves by an outcome with nowhere to go is **stuck**, never silently finished: the checker warns on save of every outcome with no route (as flows do today), and a type marks which of its outcomes are errors so they can't be left unrouted.

## 5. Node types: the catalog

Every kind of node is a **node type** in one registry, the `NODE_TYPES` extension point. Core types live in the core; modules add theirs in `register()`; plugins add theirs from their manifest (section 10). The engine knows nothing about any type: it reads the manifest, checks the node, and calls the type to run it.

**The manifest** (a TypeBox schema, so JSON Schema comes free):

| Field | What it is |
|---|---|
| `id`, `version` | `intercom/reply`, and an integer major version; a node pins `@<major>` |
| `api` | the node-type contract version it's written against (`1`), apart from Radar's version |
| `kind` | `trigger`, `action`, `agent`, `script`, `wait`, `control`, `scope`, `pure`, `human`, `sub-workflow`; an open set, used for grouping and drawing, never for dispatch |
| `title`, `summary`, `category`, `keywords` | for search |
| `use`, `avoid` | when to use it and when not, in a sentence each, for agents |
| `examples` | complete nodes, ready to copy |
| `params` | JSON Schema of its settings |
| `inputs`, `outputs` | named ports: `{ name, type, required, many, about }`; or `dynamic: true` and a function from params to ports |
| `outcomes` | named control outputs, each `{ name, about, error? }`; or dynamic from params (a switch's cases) |
| `effects` | `pure`, `reads`, `writes`, `external` (outside Radar), `spends` (money or model tokens); and `idempotent` |
| `defaults` | its timeout and retry; a type with `external` or `spends` must have a timeout |
| `cost`, `latency` | rough hints the lead plans with |
| `validate` | extra checks on one node, returning problems with a path and a fix |
| `run` | runs it (section 6) |
| `migrate` | from each older major to this one, applied only when a new version of a workflow is saved, never to a running one |
| `deprecated`, `replacedBy`, `renamed` | to retire a type or rename its ports without breaking saved workflows |

**Types of value.** A port's `type` is one of the value types in the `VALUE_TYPES` registry: `text`, `number`, `bool`, `json`, `list<T>`, `any`, and named domain types with a JSON Schema each: `radar/ticket`, `radar/pr`, `radar/diff`, `radar/findings`, `radar/event`, `intercom/conversation`. A connection is allowed when the producer's type is assignable to the consumer's (the same type, `any`, or a schema that fits). A type can be generic, like Blueprint's wildcard pins: `list<T>` in, `T` out, fixed by what's wired. New value types are registered like node types, so a capability such as "a model" or "a tool" for an agent is one more value type, never a new kind of edge.

**Versions of a type.** A node pins its type's major version, and Radar keeps every major still installed runnable, so a running workflow never changes under itself (Houdini, n8n). A plugin that ships `@2` keeps `@1` until no saved version of any workflow uses it; `radar flow upgrade <name>` saves a new version with every node migrated, for the lead to try like any other change. A port renamed in a new major is mapped by `renamed`; one that disappears is kept on the node as an orphan, with its wiring, and flagged until someone fixes it (Unreal).

**A type that isn't installed** loads as a placeholder that keeps every field. The workflow won't run, says which plugin is missing, and nothing about it is lost.

**The core node types.** Enough to cover the workflow patterns that matter (sequence, parallel split and join, exclusive and multiple choice, structured merge, first-of and n-of joins, deferred choice, cancellation of a region, bounded loops, multiple instances, sub-workflows, explicit end), and to express today's flows and development loop:

| Type | Kind | What it does |
|---|---|---|
| `core/start@1` | trigger | a run started by hand, by `radar flow start`, or by another workflow; its outputs are the workflow's inputs |
| `core/event@1` | trigger | a run started by an event of a given type that matches a filter (section 8) |
| `core/schedule@1` | trigger | a run started on a schedule |
| `core/agent@1` | agent | one agent run on a ticket: a stage, a role (or the workflows' choice), a brief; outcomes `done`, `failed`, `handed-back` and declared results; outputs declared on the node, read from the handoff |
| `core/task@1` | agent | a whole ticket with its own development workflow (as a flow step does today); outcomes are the ticket's and its PR's states |
| `core/script@1` | script | commands in the ticket's checkout or a scratch folder, checked by the policy as an agent's shell commands are; no model. It ends by named outcomes, never by "failed" for a planned exit: `exits` maps exit codes to outcomes (`{ "0": "blocked", "2": "handed-on" }`), or the script prints `{ "outcome": …, "outputs": … }` as its last line; only an exit nothing maps is `failed` |
| `core/command@1` | action | one of Radar's commands agents have as a typed tool, as the run's author: arguments checked on save (and one input per argument), the command line judged by the policy as the author's own shell command (`src/cli/tooled.ts`, handed to the node by the flows module), run detached |
| `core/ask@1` | human | a question in the inbox with options; each option an outcome; timeout required |
| `core/wait@1` | wait | until an event that matches, or a time; timeout required |
| `core/switch@1` | control | an outcome per case, by expressions over its inputs; `otherwise` |
| `core/group@1` | scope | a graph inside with one timeout, a `try` (an error inside leaves by `failed`) and cancellation of everything inside |
| `core/loop@1` | scope | a graph run again while an expression holds; `max` required |
| `core/map@1` | scope | a graph run once per item of a list, `concurrency` and how many may fail |
| `core/race@1` | scope | branches started together; the first to finish wins, the rest are cancelled |
| `core/compute@1` | pure | values from expressions, each of a declared type checked as it runs |
| `core/text@1` | pure | text from a template |
| `core/workflow@1` | sub-workflow | another workflow, by `name@version` or an alias; its ends are this node's outcomes |
| `core/emit@1` | action | records an event, for another workflow to start or wake on |
| `core/compute@1` (later) | pure | an expression over its inputs |
| `core/text@1` (later) | pure | a template over its inputs |

The development loop's own steps become types too (section 9): `core/gate-review@1`, `core/verify-findings@1`, `core/open-pr@1`, `core/pr-watch@1`, `core/pr-round@1`, `core/step-back@1`, `core/land@1`. Their constants become their params.

## 6. How a run moves

The engine is a token interpreter over a graph that never changes during the run, and it is code, not a model. A node runs when its `after` ports' tokens satisfy its `join` (`any`, the default: the first; `all`: once every port has resolved, taken or skipped, and at least one was taken). A join is a field of the node, not a node of its own. Every node also has an implicit value `outcome`, so a switch after an `all` join reads how each branch ended (`docs.outcome == 'documented'`). It ends by exactly one outcome (or, inside a `core/switch` with multiple choice, a set), and a token goes to each node whose `after` names that outcome.

**A node execution** is one durable row: the run, the node id, its scope path (`map[3]/loop[2]` inside scopes), the attempt, its status (`waiting`, `ready`, `running`, `suspended`, `done`, `skipped`, `cancelled`), a reference to the inputs it resolved (never the values: see "What's kept" below), its outputs and outcome, its error (a type, a message, the node's path), times, cost, the workflow version and the node type's version, and an idempotency key made from the run, node and scope path, not the attempt, so a retry of a call outside Radar is one call. Every number in section 11 is read from these rows.

**What `run` returns.** A node type's `run(ctx, inputs, params)` returns one of three things:

- **done now**: an outcome and its outputs (a pure node, a switch, a quick call);
- **a job**: work that goes on outside the engine (an agent run, a ticket, a script, a long call), with a heartbeat; the engine waits for the job to report, and a lost heartbeat ends the node by `timed-out`, never a hang;
- **a wait**: what would wake it (an event type and a match, a time, an answer), with its timeout.

**Skipped paths.** When a node ends by one outcome, the nodes that only its other outcomes lead to get a skip token, and so do the nodes past them (dead-path elimination, as in WS-BPEL and Argo). A join waits only for the branches its matching split started, so an `all` join after an exclusive choice never hangs on a path that wasn't taken.

**Bounds.** Every wait, job and external call has a timeout (the type's default, or the node's). Loops have `max`; a run has a step budget shared with the workflows it calls (as flows' `maxSteps` today), and nesting is capped. Cancelling a run cancels everything under it: jobs, waits, sub-workflow runs, and, best effort, work outside Radar, with the outcome recorded as `cancelled`.

**Concurrency.** A node's `policy.concurrency` limits how many of its executions run at once across runs, keyed by an expression (`one per repo`), with a queue rule: wait, replace the pending one, or cancel the running one (GitHub Actions, Inngest). Agent work still waits for the conductor's workers and checkouts as any ticket does.

**What's kept.** A node execution row stores where its inputs came from (`triage.summary`, a blob id), never the values, so customer emails and query results don't pile up in Radar's database through the numbers. Outputs that later nodes read are kept as blobs with the run. A value type or a port can be marked `sensitive` (customer data, anything from outside the team); a sensitive value is kept only for its retention (30 days by default, set per workflow), then deleted with its run's blobs while the row and its numbers stay. `radar flow run` shows a sensitive value only to the person.

**When it moves.** The conductor's loop runs the engine each pass, as it runs flows today, and an event a run waits on wakes it at once. Restarting Radar loses nothing: the engine rebuilds every run's tokens from its rows and continues.

## 7. Expressions

Conditions, contracts, filters and computed values use one small language, Radar's own, with no dependency: paths (`inputs.rows`, `event.data.customer.email`), literals, comparisons, `and`/`or`/`not`, `in`, arithmetic, a few functions (`length`, `matches`, `lower`, `now`, `days`), and nothing that loops or calls out. Every expression is checked on save against the types of what it reads, and evaluation is bounded in steps. The document says which language it uses (`"expr": "radar/1"`, the default), so another can be added later without changing the format, as Step Functions does with `QueryLanguage`. Templates (`"Fix ({triage.severity}): {title}"`) are the same paths in braces, strict as flows' are today: a missing value stops the node, never a blank.

## 8. Events from outside

**One envelope.** Every event a workflow can start or wake on has the same fields as a CloudEvent, so taking events in from outside later needs no change: `id`, `source`, `type` (`intercom.conversation.opened`, `github.pr.review_submitted`, `radar.ticket.done`), `subject`, `time`, `data`. Event types are registered in the `EVENT_TYPES` extension point, each with a JSON Schema for `data`, so a trigger's filter and the outputs it hands on are checked like any port.

**Where they come from.**

- **Radar's own events** are mapped from the event log (`created` becomes `radar.ticket.created`, with its ticket), so today's triggers keep working.
- **Services** record what their sources find as events (`service_found` today becomes typed events), and, later, a service can add a webhook route (`/hooks/<service>`), verified by the service's own signature check.
- **A generic webhook** (`core/webhook@1` trigger) gives a workflow its own URL and a secret.
- **The forge** already receives webhooks; their events become typed events instead of only a hint to poll sooner.

**Arriving once.** Events are kept in an inbox table, deduplicated by `source` and `id`. A wait that starts after its event arrived still gets it, within the event type's time to live, so a reply that comes before the wait is never lost.

**Matching a run.** A trigger starts a run per matching event (with a daily cap, as flows' triggers have). A wait wakes the run whose correlation key matches: `{ "type": "intercom.conversation.replied", "match": "event.data.conversation.id == inputs.conversation.id" }`. An event wakes at most one waiting node per run.

## 9. The development loop as a workflow

The development loop becomes `core/development`, a workflow shipped with Radar, made of the core's own node types, that reproduces today's behaviour exactly. Each ticket runs the development workflow its scope chooses: the workflows module's existing rules (by stream, repo, label, stage) choose which development workflow, and which role each agent node uses, so a stream can have its own loop. Its outline, with each repetition a bounded loop:

```
build-loop (core/loop, max 3)
  build    core/agent, stage build
  checks   core/script: the repo's checks            failed → next iteration; past 2, move up a model
  review   core/gate-review: reviewers, scope        no findings → leave the loop
  verify   core/verify-findings                      blocking → next iteration with the findings; past 2 → step-back
open-pr    core/open-pr                              lands-locally → land
pr-loop (core/loop, until merged or closed)
  watch    core/pr-watch: waits for the PR to change merged → end:merged
  step-back core/step-back: decides by its rule      holds → files the step-back, leaves the loop
  round    core/pr-round: one agent run on the findings
```

Every constant becomes a param the lead or the person can change on a version of the workflow:

| Node | Params (today's value) |
|---|---|
| `checks` | tries before moving up (2) |
| `gate-review` | rounds before a step-back (2), reviewers (2), their configurations (any the code-reviewer runs on), what blocks (correctness, security), excluded paths, scope: `branch` or `since-last-pass`, timeouts (20 min, 10 min) |
| `pr-watch` | which findings start a round (`prShepherdOn`), escalation after (2 rounds) |
| `step-back` | when: a finding back after (1) round, a check still failing after (2), the round budget (3); `skip`: states in which it doesn't fire, such as the PR waiting on another PR or its base |
| `land` | rebase rounds (2) |
| `open-pr` | draft or ready, pre-push hook retries (2) |

Radar's two requests are then edits to `core/development`: `step-back.params.skip: ["blocked-upstream"]` and `gate-review.params.scope: "since-last-pass"`. Before then they ship as settings with those names, so moving them into the workflow changes nothing for anyone. **Built** as the settings `stepBackSkip` (PR labels; the PR's labels are read on GitHub and Gitea, and the step-back window restarts when the last comes off) and `gateScope` (`since-last-pass` reads from the last reviewed head still in the branch, with that review's findings), mirrored as `skip` and `scope` on the nodes: the shipped workflow leaves them unset, so the shadow compares with the setting until a node sets its own.

**Proving it's the same.** The loop moves to the graph only when every incident replay in `test/incidents/` and every invariant passes with the graph running the loop, and the shadow comparison in phase 3 has shown the graph choosing the same next step as the code on real work for two weeks.

## 10. Plugins that add node types

A plugin adds node types in its manifest's `metadata.radar.nodes`, each a manifest as in section 5 without code. Radar runs a plugin's node out of its own process, so a plugin never runs code inside Radar and can be written in any language:

- **A command node**: `run: ["bin/look-up-order"]`. Radar starts it with the node's params and inputs as JSON on stdin and the run's identity in its environment; it writes `{ "outcome": "…", "outputs": { … } }` on stdout, or a job id and a heartbeat for long work. Its command goes through the same policy as a script role's, and its secrets through the vault, as a service's do.
- **An MCP tool node** (built, `src/services/nodes.ts`): every tool on an MCP server Radar holds is a node (`mcp/<server>/<tool>@1`), its params the tool's input schema (nothing required on save; the whole schema checked when it starts), an input per top-level argument plus `args`, outputs `result`, `text` and one per property of its output schema, and outcomes `done` and `failed`. It runs `radar mcp call` detached, as the run's author (`envAs`), so access is decided as for that author's own call. The list is what Radar last listed for each server, read again daily by the conductor. Later: a plugin naming the tools it wants offered, with `use` and `avoid` for each.
- **A role node**: an agent role the plugin ships, as `core/agent` with that role fixed.
- **Event types and value types** in `metadata.radar.events` and `metadata.radar.types`, so a plugin's trigger and its outputs are typed.

A node type from code (the core's and modules') implements `run` directly. Both kinds sit in one catalog and look the same to agents. Installing a plugin registers its types the next time the catalog is read; removing it turns its nodes into placeholders until it's back.

## 11. How agents build, measure and improve workflows

This is where the language earns its keep: the lead is its main user, and what it can see decides what it changes.

**Reading.**

- `radar flow guide`: the reference the lead reads before building (the language, the patterns, the rules of thumb, a worked example), as n8n's builder makes its agents do first.
- `radar flow types [query]`: the catalog, searched, one line per type; `radar flow type <id>` gives one in full, with ports, outcomes, effects, `use`, `avoid` and examples.
- `radar flow show <name>`: a compact view of a version, nodes in the order they run, one line each, with the numbers beside them:

```
support-triage v12 (live; v13 on 20%)   goal answered-or-filed 0.86 (target 0.9) · $0.31/run · 41 runs/7d
  new-conversation  intercom/conversation-opened@1  → triage
  triage            core/agent@1 role=triager        bug 31% question 58% noise 11% · $0.04 · 2m · contract 100%
  look-up-data      postgres/read-query@1            after triage.bug|question · failed 7% ← most failures
  answer            core/agent@1 role=support-writer after look-up-data.done · $0.21 · 6m · contract 94%
  send              intercom/reply@1 (person approves) → end:answered · reopened 12% (limit 10%) ✗
```

**Writing.** `radar flow edit <name> --ops <file> --why "…" --hypothesis "…"` applies a batch of operations to the latest version, checks the result as a whole, and saves a new version only if it's valid: `add`, `remove`, `set` (a param, input or policy by path), `connect` and `disconnect` (an outcome to a node), `insert` (a node between two), `replace` (a node's type, keeping what still fits), `wrap` (nodes into a scope or a sub-workflow). Writing a whole document stays possible (`radar flow set`), and has the same guarantee: **every save is checked as a whole before it's kept**, whether it comes from operations, a whole document, the editor or a restore. A save that would leave a workflow invalid is refused and nothing changes. A save that removes nodes, or leaves a workflow with nothing in it, lists what it removes and goes through only with those names (`--removes triage,answer`), so no flag can empty a workflow other work depends on by accident. Every problem comes back with a path, a code, what's wrong and a fix: `nodes.send.inputs.body: expects text, answer.reply is not declared; declare outputs.reply on answer, or bind body to answer.handoff`. The same operations are MCP tools, and the editor saves through them. **A save says what it stored, never what it was asked**: each value changed, as read back from the stored version with what it was (`~ review.params.scope: unset → "since-last-pass"`), and the version live after it; a `set` path reaches a node by its id wherever it is (or through the scopes it's in), a field no node has is an error (`unknown-field`), and a batch that changes nothing saves nothing, so an edit can't report success and store nothing. **A shipped revision never replaces someone's own**: when the live `development` isn't one Radar shipped, a new revision is saved beside it as a draft with its params (by node id), once, and the lead hears what it changes (`flow_revision_offered`); `radar doctor` names it until it's promoted.

**Trying before it's live.**

- `radar flow check <name>`: every problem and warning (unrouted outcomes, unbounded waits, effects without approval, nodes no metric reaches) without saving.
- `radar flow dry-run <name> [--replay <run>]`: runs a version on recorded inputs with every node whose effects reach outside Radar stubbed (its recorded output, or a mock the type provides), so the lead sees the path a change would take before it spends anything.

**The goal.** Each workflow states its goal in words, one primary metric (what share of runs reach which ends, cost per success, time to an end) with a direction and a target, and guardrails with limits. Each node can state a contract on its outputs, checked by code when it ends. The lead judges a workflow by its goal, and a node by its contract, its share of failures, cost and time, and how often its back-edges are taken.

**Numbers.** `radar flow numbers <name>` gives per version: the goal metric and guardrails with intervals; per node, runs, each outcome's share, contract passes, cost, time and waiting time; per edge, how often it's taken (a rework loop taken half the time is the place to look); and how many runs followed a path the graph was designed for.

**Finding the node to change.** `radar flow why <run>` explains a run that missed its goal in order of trust: the first contract that failed; then the node with the largest share of the cost, time or rework; then, for an expensive change, a replay from the node in question with its input recorded, the candidate change applied, and the rest stubbed; only then a model's reading, labelled as a guess.

**Versions and experiments.** Every version keeps who made it, why, its hypothesis, and its parent. `radar flow history <name>` is the lead's experience table: each version's hypothesis and what its numbers did, so it doesn't repeat a change that failed. `radar flow try <name> --version 13 --share 20` sends a share of new runs to a candidate (chosen by run id, so each run stays on one version); the flows module compares the two on the goal and guardrails over the try's own runs, requires a minimum number of runs on each side, and reports cost and time beside the outcome rather than one number. `radar flow promote` moves `live`; `radar flow rollback` moves it back in one step, and a guardrail broken during a try rolls it back by itself and tells the lead. Who may change what: a workflow the person locked is the person's alone. In a development workflow, the lead at autonomy 3 may change params and an agent node's role (what `radar workflow set` allows today); at autonomy 4 (drive) it may also change the structure: add, remove or swap nodes, or give a stream a different development workflow. Below 4, a change to the structure goes to the person as a question, as a role's widening does. The autonomy that counts is the ceiling the person set for the stream (General's for workflows no stream owns): levels above 3 can't be set yet, so the ceiling is how the person lets the lead change structure. Below the ceiling a change needs, the lead saves it as a draft (a draft runs nothing) and asks the person to promote it. The lead's changes are recorded as `agent:lead`, however its command ran. A workflow the lead built itself follows the lead's autonomy and the person's limits, as flows do today.

## 12. What stays fixed, and how it grows

Fixed in `workflow/1`: nodes keyed by id; ports and params by name; `type@major` on every node; every edge stored once, in `after` on the node it leads to; cycles only as loop scopes; tokens and joins as section 6 says; types read from the catalog, never stored on edges; expressions named by language; unknown fields kept.

Grows without a new format: new node types, value types and event types (registries); new params, outputs and outcomes on a type (a new major when one is removed or changes meaning); new expression languages (`expr`); new fields on nodes and documents (optional, ignored by older readers); new scopes (they're node types); plugin data (`ext`).

Left out on purpose: goto (jumps between arbitrary nodes; loops are scopes), the general OR-join, code in the document, types on edges, positional anything, unbounded waits and loops.

## 13. The editor

The Flow page becomes a builder on the xyflow canvas it already uses (`@xyflow/react`, ELK layout): a palette from the catalog, nodes drawn with their typed handles (data inputs on the left, outputs on the right, outcomes along the bottom), a connection allowed only where types fit (`isValidConnection` from the value types), an inspector built from each type's params schema, and a run overlay with each node's numbers. Every change in the editor is one of the operations in section 11, saved as a version with its why, so a person's edit and the lead's are the same kind of thing and both can be rolled back.

## 14. Order of work

Each phase ends with something usable, and nothing breaks for existing flows or the development loop until its replacement is proved.

**Where it stands.** Phase 1 is built (`src/lib/workflow-doc.ts`, `src/lib/expr.ts`, `src/nodes/`, `src/flows/`), with what phases 4 and 5 need first: numbers per workflow and node against a goal, promote and rollback, and the Flow page drawing each workflow with its numbers, problems and runs, a JSON editor that checks before it saves, and its versions. What was learned building it:

- **An outcome nothing follows is a warning, not an error.** Requiring every outcome routed made every agent node list `cancelled`, `no-output` and `timed-out` before it could be saved; a warning on save and a stuck run that the lead hears keeps the guarantee without the noise. A type's own default timeout (an agent's 7 days) is a backstop and isn't warned about; one the node sets is.
- **A type declares what its expressions and templates may read**: `roots` (a trigger's and a wait's `event`) and `exprs(n)` (the param expressions the checker parses, such as a switch's cases), so the checker validates every expression without knowing the type.
- **The document's format lives in `lib`.** The data layer stores documents, and imports nothing above `lib`.
- **Converted flows.** Each step became a node, `otherwise` became the outcomes no other exit names, a parallel step a group whose `all:` exits read each branch's `outcome` in a switch with `join: all`. A flow that looped back can't convert; the lead is told and rewrites it with `core/loop`.
- **Phase 2 is built** (`src/nodes/events.ts`, `src/flows/events.ts`, `src/flows/event-types.ts`, `src/ingest/event-types.ts`, `src/plugins/nodes.ts`): Radar's log read into the inbox as typed events once each, with a time to live; `core/event` and `core/wait` name a type and their filters' paths are checked against its schema; a wait reads from its run's start, so an event that came before the wait isn't lost, and an event wakes one wait per run; `service.inbound` (a message or a customer's conversation, sensitive); `radar flow events`; plugins' command and role nodes through `NODE_SOURCES`. Decided while building it: **the inbox is fed from the log**, not written to by modules, so a module records what happened as it always has and registers a type that maps it, and modules stay apart; **a wait looks back to its run's start**, not to the type's whole time to live, so a wait never wakes on what happened before its run existed; **a plugin node's command is the plugin's own**, never a line the workflow's author writes, so there's no shell line for the policy to read and what runs is what the person installed; **requirements aren't declared** on the document but read from its node types, so a workflow can't say it needs less than it uses (a missing type is a placeholder that keeps every field, and the checker names its plugin). Not yet: webhooks into the inbox, typed events from more services' sources beyond `service.inbound`, value types and event types from plugins' manifests.
- **Phase 4 is built** (`src/flows/why.ts`, `dry-run.ts`, `guard.ts`, edges in `numbers.ts`): numbers per edge with a loop's extra rounds as rework; `radar flow why`, read from the run's records in order of trust (contract, error, stuck, then cost, time, rework); `radar flow dry-run`, the real engine on a database of its own in memory with every node that isn't pure ended at once by a replayed, assumed or first outcome, so its semantics never drift from the engine's; a version the lead made that misses a guardrail its parent kept over 5 finished runs put back, the person's left live with the lead told. Decided: **rollback without a try** compares a version with its parent one after the other (the first release has no weighted tries), and only the lead's changes roll back by themselves; **why asks no model**: what a model would guess is left to the lead, who reads the same records.
- **Phase 5 is built** (`packages/web/src/components/GraphEditor.tsx`, `POST /api/flows/apply`): editing on the canvas, every gesture one operation, the pending list applied and checked by the server after each so the canvas never draws what a save would refuse; typed handles (outcomes right, inputs top, outputs bottom, a `+` input on types that take any), a palette from the catalog, an inspector built from each type's params schema, and edge shares on the read-only graph. Decided: **the canvas lays itself out** (ELK, as the read-only graph): positions aren't part of the document, so a save by an agent and one by hand diff the same. Starter workflows (`src/flows/starters.ts`: triage, weekly review, second opinion, release) are what **New workflow** and `radar flow set --from` begin from. Decided: **a starter names nothing of anyone's** (no repo, role or person: the stage's rules and the run supply them) and **checks with no warning and dry-runs to an end**, both kept by a test, so a person can save one as it is.
- **Phase 3 is built: the loop runs on the graph** (`src/tasks/loop.ts`, `src/conductor/steps.ts`, `src/flows/nodes/development.ts`, `src/flows/loop.ts`, `src/flows/shadow.ts`, `src/flows/loop-path.ts`): a new ticket's development loop is a run of its development workflow. `development` is work, then Radar's checks, the review gate and delivering a change (open-pr, then land when it lands locally) in a bounded build loop, then the PR's loop (watch, decide on a step-back, queue a round, and the round's own work, checks, review and push). Its nodes act through the code's own steps (`checksStep`, `reviewStep`, `deliverStep`, `landPassed`, `stepBackNow`, `queueFollowerRound`), so there's one way to start a worker, review a change, land it or queue a round. Every limit the loop had is a param with today's value as its default (Radar's checks' tries; the gate's rounds, scope, reviewers, their configurations, what blocks, excluded paths and timeouts; the step-back's limits and `skip`; land's rebase rounds; open-pr's draft and hook retries; the PR's triggers and escalation), and a setting that mirrors one (`stepBackSkip`, `gateScope`, `prShepherdOn`) is the default where the node leaves it unset. Who runs the loop is chosen per stream and repo by the workflows module (`radar workflow set <name> --loop graph|shadow|code --development <flow>`, through `LOOP_CHOICE`), graph and `development` by default; a ticket's choice is pinned when it's first claimed (`wf_loops`), so a change applies to new tickets, and one ticket moves with `radar flow loop <ticket> code|graph|shadow`. While the code path exists the shadow runs both ways: beside each decision the graph makes, the code's rule answers, and `radar flow shadow` shows both. `radar flow dry-run development --ticket <id>` walks a version on what a recorded ticket's loop did (its events, whoever ran it) and says where it would leave that path. Decided: **the hand-back is settled where the worker's checkout is**: the review gate and delivering run in the worker's process (or the hub's `radar node finish-run`), as they did, and the run's nodes act there inside the hand-back (`LOOP_RUNNERS`' `handBack`); the conductor moves a run between hand-backs (`pass`, each tick and after each read of the PRs) and never runs a node that needs the checkout without one; a hand-back no node takes is settled by the code, with a `loop_fallback` event. **Tickets in flight keep the code**: one claimed before its loop was pinned runs the code with the workflow in shadow. **Back to the code is safe mid-flight**: switching a ticket stops its run and leaves the ticket where it is for the code to go on (`loop_switched`). **The loop's node types go in any workflow that can give them a ticket**: from `core/ticket-ready` or a `ticket` input; the nodes that read a hand-back (Radar's checks, the review gate, open-pr) also need a `core/work` before them in their graph. **A run ends where the code takes over**: after a PR's step-back the run ends `stepped-back`, and the PR's follower works it as the code does until the ticket is queued again. **Still to do:** phase 6, below.
- **Phase 6: the whole loop on the graph** (in progress; steps 1 and 2 are built). Phase 3 put the loop's decisions on the graph; what's left in code is of three kinds. **The code path**, kept so a ticket could go back to it and the shadow could compare. **Steps too coarse to tune**: `core/gate-review` starts the reviewers, verifies each finding, decides what blocks and counts rounds inside one node. **What should stay code**, because the lead edits workflows and must not be able to widen its own limits: the policy hook, choosing configurations and holds, the pool and its disk rules, worker caps and stream reserves, what a run and a round are and the invariants on them, and the git and host operations with their own safety (a push with a lease, landing, keeping Radar's ids out of what's pushed). The line: the workflow decides what happens, in what order and with what limits; the code does each step safely. In order:
  1. **The code path goes.** Every development ticket's loop is a run of its development workflow: no code or shadow mode, no per-ticket switch, no shadow (`loop_shadow` stays readable for the dry run; decisions are recorded as `loop_decided`). Tickets claimed before are adopted where they are: at their next hand-back, at their next claim, or, with an open PR, by a run that starts at watching it. A hand-back no run can take goes to a fresh run of the shipped `development`; failing that it waits in review and the lead hears. The flows module stays removable: without a module that runs the loop (`LOOP_RUNNERS`), a hand-back waits in review unchecked, PRs are only read, and `radar doctor` warns that nothing runs the development loop. Built (`src/flows/loop.ts`, `src/flows/decisions.ts`, `src/prs/prs.ts`, `unsettled` in `src/conductor/steps.ts`). Decided while building it: **the follower only reads**: it makes a backlog ticket for a followed PR that needs a round and has none, refreshes a queued round's brief on each read, and the run queues every round; **a read decides once**: the watch acts on a full read made after the ticket's last run ended (`decidedAfter`, a run epoch, since clocks can't order a round and a read in the same second), never on one that found nothing changed; **a step-back on a PR doesn't end the run**: the watch waits while it's open, then follows the PR from its decision; **a queued ticket gets its run when it's claimed**, so a pass doesn't start runs for work still waiting on a blocker; **a decision the person or lead waits on holds rounds** (`hold` on the PR's read: closing it, the last round's case, nothing beyond its base).
  2. **The workflow moves its ticket's status.** When the conductor assigns a ticket to a workflow (starts its run, from `todo`), it sets the ticket `in_progress`; that's the only way into `in_progress`, and the only status change the code makes. Every later one is a node's: `core/ticket-status` (a core node type) sets its run's own ticket to `review`, `done`, `backlog` or `cancelled`, with a reason, and the shipped `development` puts one where each decision is made (the person's review, a PR opened or merged, a step-back, nothing to do). What follows from it:
     - **`todo` means "waiting for a workflow", not "start a worker".** A `core/work` node asks for a worker for its ticket and the run waits; the conductor starts workers for the work nodes that wait (in the order, reserves and caps it uses now), and the ticket stays `in_progress` through every round. A run (a worker's claim, `claimed` to `released`) and a round are what they are now.
     - **"A worker is on it" is read from the workers, never the status.** The conductor's live-worker counts, recovery of claims whose worker died, the hub's branches in use and Home's running list join on a live worker, since an `in_progress` ticket may have none (watching its PR, waiting for a reviewer or the person).
     - **A run that ends leaves no ticket `in_progress`.** If a workflow ends without setting a status, the engine sets `review` with the run's outcome, and the lead hears; an invariant checks that every `in_progress` ticket has a running run or a live worker.
     - **Only a ticket's own run sets its status, and never `in_progress` or `todo`.** Starting over is `radar flow loop <ticket> restart`, which ends the run and puts the ticket in `todo`. The person and the lead still set any status by hand (`radar status`), which ends the run first. The checker warns when a development workflow can reach `done` without delivering (open-pr, land or a merged PR) before it.
     - **When `done` comes is the workflow's choice.** The shipped `development` sets `done` when the PR merges or the work lands, so a ticket stays open while its PR is followed, and the tickets after it start once its work is in. A workflow that wants them to start earlier sets `done` when the PR opens.
     - **Stages without a workflow keep the code's transitions** until they have one (research, plan and step-back tickets).

     Built (`src/tasks/tickets.ts`, `src/flows/loop.ts`, `src/flows/nodes/development.ts`, `src/conductor/steps.ts`, `src/prs/`; the shipped `development` is revision 5). Decided while building it: **a run asks for a worker with a flag, not a status**: `tickets.wants_worker`, set by a `core/work` node and cleared by a claim or any status change, so `todo` stays "not yet given to a run" and the ready queue reads both; **a release keeps a held ticket** only when a run owns it and nobody needs to decide anything (`decide` sends asks, proposals, stops, unshipped work and hand-backs that don't proceed to `review`), and a gated stage's review hand-back still goes through the gate; **the review gate parks a step-back itself** (backlog, naming the step-back), since a status node outside the build loop can't see the step-back's id; a PR round's step-back stays with its run; **a merged PR's ticket waits for its base build in `backlog`**, not `review`, so it isn't the person's to read; **a stop keeps the ticket with its run**: `radar stop` and restarts leave it `in_progress`, asking for a worker; **the engine's net is `settle`**, after every pass and restart, and not an invariant, because a run ending is the event that decides it. The shipped revision ends its runs that stop short (held, at the limit) at a `core/ticket-status` node that hands the ticket to the person.
  3. **Nodes run where the checkout is, back to back.** A node type says it needs the ticket's checkout (`checkout: true`); the engine runs such a node inside a hand-back, or else borrows a checkout of the ticket's branch from the pool (never a new clone), so a node can act on a change after its worker has gone (a review once a reviewer can run, a script check the lead adds). Inside one hand-back, nodes run one after another without waiting for a conductor pass.
  4. **The review gate as nodes.** `core/review` (reviewers in parallel, each a configuration, answering typed `radar/findings`), `core/verify` (each finding checked), and the blocking decision as a `core/compute` and `core/switch` over the verified findings and the round count, so the lead can change who reviews, how findings are verified and what blocks, or add a reviewer for some paths only. `core/gate-review` stays as the shipped composite for versions that use it.
  5. **A PR's changes as events.** The follower's reads become typed events (`radar.pr.findings`, `radar.pr.merged`, `radar.pr.closed`), `core/pr-watch` waits on them and wakes at once, and any workflow can start on them.
  6. **From the first runs on the graph** (two days, about 25 step-backs, 2026-12-19 to 21). Fixed: a run that never saw its PR merge (a PR wasn't tied to the ticket that opened it, and its rounds went to a new ticket), a PR round's work that waited for a gated hand-back rounds never make, a round with no new commit that sat in review (a head that passed passes again; findings answered without a commit are verified again beside the answers), work that sat in review when no reviewer could run (it waits, then goes back through review once one can), a failure the runner caused that cost a round (it runs again once first: the watch's `rerun`), a flaky pre-push spec that cost a round (deliver's `hookRerun`), and test-strength findings counted as correctness (their own kind, `tests`, which `review.blocks` can leave out). Whether a ticket stays open while its run follows its PR is step 2. Not loop shape, so not here: a tracker issue filed when a PR needs one to open, the lead's notes reaching the next round's brief, plan passes that file work already decided or covered, and asks repeated.
- **Pure nodes, joins and scopes are built** (`src/flows/nodes/pure.ts`, `core/race` and `core/map` in `src/flows/nodes/control.ts`): `core/compute` and `core/text`; `list<T>` typed by its items, assignable item by item, with `list` as `list<text>`; `"join": {"n": k}`; a race is a group whose winner is the node that reached the exit; a map runs an instance per item (`map#3`), `concurrency` at a time, with `item` and `map.index` read inside it. Decided: **a map keeps no copy of its items**: each instance reads its item again from the input the map was given, which is a reference, so a sensitive list is forgotten on its schedule; **an item ends by `done` or `failed`** (the map's only exits), and the map fails as soon as more items failed than `failures` allows, cancelling the rest; **a computed value is checked against its type as it runs**, so a wrong type fails the node instead of reaching the next one; **no generic type variables on ports** (`list<T>` in, `T` out): a map's `item` takes its type from the list it's bound to, which is the case that needed it.
- **Weighted tries are built** (`src/flows/tries.ts`, the `wf_tries` table): `radar flow try`, a run's version chosen by a hash of its id, the comparison, and a candidate the lead tried stopped when it breaks a guardrail the live version keeps. Decided: **the flows module compares the versions**, not the evals module, since modules don't call each other and the numbers are the flows module's own; **anything that moves live ends the try** (`setLive`), since its comparison was with the version that ran before; **a share is at most 50%**, past which the candidate should be promoted; **a candidate that can't run as it is now** (a plugin's node type gone) leaves its runs on live rather than failing them.
- **Events from outside are built** (`src/flows/webhooks.ts`, `HOOK_ROUTES` in `src/forge/hooks.ts`): `core/webhook` with its URL on the conductor's webhook listener and its secret set by the person (`radar flow webhook`), each signed delivery kept once in the inbox by its id as `webhook.<workflow>.<node>`, a CloudEvents envelope (structured or binary) read as the event's own fields; git hosts' webhooks as `forge.hook`. Decided: **one listener for every webhook**, the one git hosts already use, with modules adding routes through `HOOK_ROUTES`, so there's one port to open and one place that reads bodies; **the flows module writes its own deliveries into its own inbox** (the log records only that one came), since a delivery's body is someone else's data and the log is kept for good; **the person sets every secret**, as with git hosts and services, so an agent can add a webhook node but nothing reaches it until the person runs the command; **signatures as GitHub and Gitea make them**, so most senders work as they are. Not yet: a service's own webhook route.
- **Not yet:** contracts' numbers on the page, blobs for outputs (outputs are kept on the execution row, sensitive ones forgotten after the retention), concurrency keys, and moving nodes by hand.

1. **The language core.** The document and its checker; `NODE_TYPES`, `VALUE_TYPES` and `EVENT_TYPES`; the manifest contract; the expression language; the core control, scope (group and loop), trigger, agent, script, ask and wait types; the store with versions, aliases and restore, every save checked as a whole; the engine with node-execution rows that keep references, not values; `radar flow guide|types|type|show|set|edit|check|start|runs|run|history|restore` and their MCP tools. Today's flows convert to `workflow/1` (each step a node, exits as outcome routes) and run on the new engine; `radar flow` keeps working as a name for the same thing.
2. **Events and plugins.** Typed events from Radar's log and from services, the inbox with dedup and time to live, `core/event` and correlated waits; command nodes and role nodes from plugins; `requires` and placeholders.
3. **The development loop as a workflow** (built; the code path goes in phase 6). The loop's node types, `core/development` reproducing today's loop, run first in shadow (the graph decides, the code acts, every difference recorded), then for real once every replay and invariant passes and two weeks of shadow show no difference; then the code path goes. Radar's two requests ship before this as settings with the same names.
4. **Measuring and improving.** Numbers per node and edge, goals and contracts, `radar flow numbers|why|dry-run|promote|rollback`, the experience table, guardrail rollback, and the lead's guidance on when to change a node, insert one, or start again.
5. **The editor.** Editing on the Flow page, with the palette, typed handles, the inspector and the run overlay.
6. **The whole loop on the graph.** The code path goes; the workflow moves its ticket's status (`core/ticket-status`), the conductor only into `in_progress`; nodes run where the checkout is, back to back; the review gate as nodes; a PR's changes as events.

**Later, when a real workflow needs it.** A service's own webhook route (`/hooks/<service>`, a `webhook` on the service contract that verifies and maps its deliveries), so Slack and Intercom messages arrive at once rather than at the next read. The format already has room for each (they're node types, value types, event types or commands), so adding one changes no saved workflow.

## 15. Decided

- **Expression language.** Our own, and kept tiny. The document names it, so another can be added later without changing the format.
- **How much of the development loop the lead may change.** At autonomy 3, params and an agent node's role, as `radar workflow set` allows today. At autonomy 4 (drive), the structure too: adding, removing or swapping nodes, or replacing a stream's whole loop. Below 4 a structural change is asked of the person. A locked workflow is the person's alone at any level.
- **Plugin code inside Radar.** No. Plugins' nodes run outside Radar (a command, a role), through the same policy as a script.
