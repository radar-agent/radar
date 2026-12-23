// What an agent (or a person) reads to build and change workflows: the language in one page (`radar flow guide`), the
// catalog of node types (`radar flow types`) and one type in full (`radar flow type <id>`). The catalog parts are
// read from the installed types and the expression language, so they never drift from the code.

import { Value } from "typebox/value";
import { FUNCTIONS } from "../lib/expr.ts";
import { FORMAT } from "../lib/workflow-doc.ts";
import { MAX_STEPS } from "../nodes/check.ts";
import { type NodeType, nodeTypes, outcomesOf, portsOf, typeRef, valueTypes } from "../nodes/types.ts";
import { PARAMS_LEVEL, STRUCTURE_LEVEL } from "./store.ts";

export function guideText(): string {
  return `# Workflows: the language

A workflow is a graph of typed nodes, saved as JSON (format ${FORMAT}). Each node has a type from the catalog (radar flow types), params (its settings), inputs (values read from other nodes), outputs (values it produces) and outcomes (the ways it can end). It ends by exactly one outcome, and every node that names that outcome in its \`after\` starts next. Read one with radar flow show <name> (--json for the document); change one with radar flow edit (operations) or radar flow set (a whole document). radar flow starters lists small workflows to begin from (a triage, a weekly review, a second opinion, a release), and radar flow set <name> --from <starter> saves one to change from there.

## The document

  {
    "radar": "${FORMAT}",
    "title": "A customer report, triaged and fixed or answered",
    "goal": { "about": "…", "metric": { "name": "fixed-or-answered", "ends": ["fixed", "answered"], "want": "high", "target": 0.9 } },
    "inputs": { "report": { "type": "text", "about": "the report, in words" } },
    "nodes": {
      "start":  { "type": "core/start@1" },
      "triage": { "type": "core/agent@1", "after": ["start.fired"],
                  "params": { "title": "Triage: {run.title}", "brief": "Read {input.report}. Bug, question or noise?", "stage": "research" },
                  "outcomes": ["bug", "question", "noise"], "outputs": { "severity": { "type": "text" } } },
      "fix":    { "type": "core/agent@1", "after": ["triage.bug"], "params": { "title": "Fix ({triage.severity}): {run.title}", "stage": "build" } },
      "answer": { "type": "core/agent@1", "after": ["triage.question"], "params": { "title": "Answer: {run.title}", "stage": "research" } }
    },
    "ends": { "fixed": ["fix.done"], "answered": ["answer.done"], "dropped": ["triage.noise"] }
  }

- **Node ids** are lowercase letters, digits and dashes, chosen once and never reused for another meaning: a node's numbers follow its id from version to version. Rename with \`title\`, never by changing the id.
- **Edges** live on the node they lead to: \`"after": ["triage.bug"]\` starts it when triage ends by bug. With several, \`"join": "any"\` (the default) starts it on the first; \`"all"\` waits until every one has resolved (taken or not) and starts it if any was taken; \`{"n": 2}\` starts it on the second taken, and skips it once fewer than n can be. A path not taken is skipped, so a join never waits on it.
- **Ends** name the ways a run finishes and the outcomes that reach each. A run ends at the first end reached; what's still running is cancelled.
- **An outcome nothing follows stops the run as stuck**, and the lead hears it. Saving warns of every one; an error outcome (cancelled, failed, timed-out) left unrouted is worth routing.
- **No cycles.** Work that repeats is a core/loop with a \`max\`: its graph runs again on its \`again\` exit; past max it ends by \`limit\`. Branches that run side by side are a core/group, or several nodes after the same outcome; a core/race ends on the first of its branches to reach an exit (its \`winner\` output names it); a core/map runs its graph once per item of its \`items\` input, \`concurrency\` at a time, where \`item\` is the item and \`map.index\` its place from 1, and each item ends by the map's exit \`done\` or \`failed\`.
- **Values.** An input is \`{"from": "<node>.<output>"}\`, \`{"value": …}\`, \`{"expr": "…"}\` or \`{"template": "…"}\`. A node can read a node that comes before it on every path (or with coalesce(…) where it may not have run). Every node's \`outcome\` can be read too: \`docs.outcome == 'done'\`.
- **Run values**: \`input.<name>\` (the workflow's inputs), \`run.title\`, \`run.brief\`, \`run.repo\`, \`run.stream\`, \`run.id\`, \`now\`, inside a loop \`loop.iteration\` (from 1), and inside a map \`item\` and \`map.index\` (from 1).
- **Types of value**: text, number, bool, json, any, and lists of any of them, \`list<number>\` (plain \`list\` is \`list<text>\`). radar flow types --values lists the rest.
- **Policy** on any node: \`"policy": {"timeout": "2h", "retry": {"max": 2, "on": ["failed"]}}\`. A node with a timeout gains the outcome timed-out.
- **Contract**: checks on a node's outputs, run when it ends and counted in its numbers: \`"contract": {"reply": "length(value) > 20"}\`.
- **limits**: \`{"steps": ${MAX_STEPS}}\` is the most nodes a run (with the workflows it runs) starts; \`{"retention": "30d"}\` how long sensitive values are kept (an input or output marked \`"sensitive": true\`).
- **goal**: what the workflow is for, and the number that says how well it does: \`metric\` (\`ends\`: the share of runs ending at these, or \`measure\`: minutes) with \`want\` high or low and a \`target\`, and \`guardrails\` with a \`limit\`. radar flow numbers <name> reads them.

## Templates and expressions

Templates are text with paths in braces: "Fix ({triage.severity}): {run.title}". A path with no value stops the run as stuck; it never fills in a blank.

Expressions (radar/1): paths, literals ('text', 1.5, true, null, [1, 2]), == != < <= > >= in, and or not, + - * / %, and these functions:
${Object.entries(FUNCTIONS)
  .map(([k, f]) => `  ${k}: ${f.about}`)
  .join("\n")}
A dash is part of a name (look-up-data), so put spaces around minus. A missing path is null.

## Changing one

Every change is a new version; the live one is what new runs take. A save is checked whole and refused with every problem, each with its path and often a fix, whoever wrote it and however. A change that drops nodes the live version has must name them (--removes a,b), so nothing goes by accident. Give --base <version> when you read it first: if it changed since, the save is refused and nothing is lost.

A set's path starts at a node's id, wherever the node is (ids are unique in the whole workflow): review.params.scope sets review's params though review is inside a loop, and so do build.review.params.scope and build.nodes.review.params.scope. A field no node has is refused, and so is a batch that changes nothing. Every save prints what it stored, a value to a line (~ review.params.scope: "branch" → "since-last-pass"), and which version is live now: read it before you say a change is live.

  radar flow check --file doc.json                       check without saving
  radar flow set <name> --file doc.json --why "…" [--hypothesis "…"] [--removes a,b] [--base n] [--draft]
  radar flow edit <name> --ops '<json>' --why "…"        operations, applied in order to the live version:
      {"op": "add", "id": "review", "node": {…}, "in": "<scope>"}       {"op": "remove", "id": "review"}
      {"op": "set", "path": "triage.params.role", "value": "triager"}    (value null removes it)
      {"op": "connect", "from": "triage.bug", "to": "fix"}             {"op": "disconnect", …}
      {"op": "end", "from": "fix.done", "end": "fixed"}                {"op": "unend", …}
      {"op": "insert", "id": "review", "node": {…}, "from": "fix.done", "to": "ship", "via": "approved"}
      {"op": "replace", "id": "fix", "type": "core/workflow@1", "params": {…}}
      {"op": "wrap", "id": "fix-loop", "type": "core/loop@1", "params": {"max": 3}, "nodes": ["fix", "checks"]}
  radar flow history <name>; radar flow restore <name> <version> --why "…"; radar flow promote <name> <version> --why "…"; radar flow rollback <name> --why "…"

Who changes what: the person always; Radar, when the person has set General's ceiling (not its level: radar stream lists both) at ${PARAMS_LEVEL} or more, changes params, titles, timeouts and an agent node's role, and at a ceiling of ${STRUCTURE_LEVEL} the structure too (nodes, edges, ends). Below that, save the change with --draft (any change to a workflow that isn't locked; a draft runs nothing) and ask the person to promote it; promoting or trying a draft is held to the same levels. A locked workflow is the person's alone. Say in --hypothesis what a change should do to the numbers, and read them again after (radar flow numbers <name>).

## Improving one

Judge a workflow by its goal, and a node by its contract, its share of failures, cost and time, and how often its back-edges are taken (radar flow numbers <name> lists each edge: a loop's again taken half the time is the place to look). For a run that missed its goal, radar flow why <run> names where to look, most certain first. Then:

- **Change a node's params** when it's doing the right thing badly: a brief, a timeout, a role, a model.
- **Insert a node** when a step is missing: a cheap check before an expensive agent (a script, a switch on the triage), or a question before something goes out.
- **Start again** (a new workflow, or a whole new version with --removes) when its numbers stay off after two or three changes to the same node: the shape is wrong, not a setting.

Before a change goes live, try it: save it with --draft, run radar flow dry-run <name> --replay <run> on a run that went wrong (--assume node=outcome to take a path), and promote it only if it takes the path you meant. Say in --hypothesis what it should do, and check radar flow history <name> first so you don't repeat a change that didn't work. A version you made that breaks a guardrail its parent kept, over 5 finished runs, is put back by Radar, and you're told.

## The development loop

The development workflow is Radar's own loop, shipped with Radar: every development ticket (a build in a repo, or a PR's round) gets a run of it (core/ticket-ready). A build loop (core/work waits for the worker's hand-back; core/checks, core/gate-review, core/open-pr, and core/land for work that lands locally) and then the PR's loop (core/pr-watch, core/step-back, core/pr-round, and the round's own work, checks, review and push). Its nodes act through the code's own steps. Its params are the loop's limits with today's values when unset (checks tries; the gate's rounds, reviewers, configurations, blocks, exclude, timeouts and scope; open-pr's draft and hookRetries; land's rounds; pr-watch's on and escalateAfter; the step-back's limits and skip): edit them and the next ticket runs that way. A ticket keeps the version and the workflow it started with. Which development workflow a stream's or repo's tickets run is a workflow rule: radar workflow set <name> --development <flow>; radar flow loop [<ticket> restart] shows each ticket's loop or starts one again from where it is. Each decision is kept with its facts and limits (loop_decided), and radar flow dry-run development --ticket <id> walks a version on what a ticket's loop did. The loop's node types go in any workflow that gives them a ticket (core/ticket-ready, or a ticket input); core/checks, core/gate-review and core/open-pr also need a core/work before them in their graph.

## Running

  radar flow start <name> --title "…" [--input k=v]… [--brief "…"] [--repo r] [--stream s]
  radar flow runs [--flow name] [--all]; radar flow run <id>; radar flow stop <id> --why "…"; radar flow resume <id> [--at node] [--latest] --why "…"

A run's tickets are filed as whoever started it, under the same autonomy as their own. Trigger nodes (core/schedule, core/event) start runs by themselves, as whoever saved the live version, at most \`max\` a day each.

## Events

core/event and core/wait name a typed event (radar flow events lists them; radar flow events <type> gives its fields and the latest that came): radar.ticket.created, radar.pr.closed, radar.flow.signal, service.inbound (a message or a customer's conversation, sensitive). Their filters read event.data.<field>, checked on save. A wait reads every event since its run started, so one that came before the wait was reached still counts; correlate with the run's own values (\`event.data.meta.conversation == input.conversation\`). Each event wakes one wait of a run. A name with no dot is a kind in Radar's log (created), read as it is (event.labels).

## Plugins' nodes

A plugin adds node types in its manifest (metadata.radar.nodes): \`<plugin>/<name>@1\`, a command it runs outside Radar or one of its roles as an agent's ticket. They're in radar flow types while the plugin is switched on; a workflow that uses one whose plugin is off or gone keeps every field and won't run until it's back.

Value types: ${valueTypes()
    .map((v) => v.id)
    .join(", ")}.
`;
}

/** The catalog, a line or two per type, by category. */
export function typesText(): string {
  const types = nodeTypes();
  const cats = [...new Set(types.map((t) => t.category))];
  return `${cats
    .map(
      (c) =>
        `${c}\n${types
          .filter((t) => t.category === c)
          .map((t) => `  ${typeRef(t).padEnd(20)} ${t.summary}${t.deprecated ? ` (deprecated: ${t.deprecated})` : ""}`)
          .join("\n")}`,
    )
    .join("\n\n")}\n\nradar flow type <type> shows one in full: its params, ports, outcomes and examples.\n`;
}

/** The kinds of value a port or an input can carry, the base ones and those modules add. */
export function valuesText(): string {
  const types = valueTypes();
  const w = Math.max(...types.map((t) => t.id.length)) + 2;
  return `${types.map((t) => `  ${t.id.padEnd(w)} ${t.about}${t.sensitive ? " (sensitive)" : ""}`).join("\n")}\n\nlist<type> is a list of any of them (plain list is list<text>).\n`;
}

/** The params of a type, from its schema: name, whether it's needed, and what it is. */
function paramLines(t: NodeType): string[] {
  const s = t.params as { properties?: Record<string, { description?: string; type?: string; anyOf?: unknown[] }>; required?: string[] };
  return Object.entries(s.properties ?? {}).map(
    ([k, v]) =>
      `  ${k}${(s.required ?? []).includes(k) ? "" : "?"}: ${v.type ?? (v.anyOf ? "one of several" : "")}${v.description ? `  ${v.description}` : ""}${(t.templates ?? []).includes(k) ? "  (template)" : ""}`,
  );
}

export function typeText(t: NodeType): string {
  const example = t.examples[0]?.node ?? { type: typeRef(t) };
  const outs = outcomesOf(t, example, { doc: { radar: FORMAT, title: "", nodes: {}, ends: {} } });
  const ports = (which: "inputs" | "outputs") => portsOf(t, which, example);
  return [
    `${typeRef(t)}: ${t.title} (${t.kind}${t.effects.length ? `; ${t.effects.join(", ")}` : ""}${t.timeout ? `; times out after ${t.timeout} unless it says` : ""})`,
    t.summary,
    `Use: ${t.use}`,
    ...(t.avoid ? [`Avoid: ${t.avoid}`] : []),
    "",
    "Params:",
    ...(paramLines(t).length ? paramLines(t) : ["  none"]),
    ...(typeof t.inputs === "function"
      ? ["Inputs: any named inputs it's given"]
      : ports("inputs").length
        ? ["Inputs:", ...ports("inputs").map((p) => `  ${p.name}: ${p.type}  ${p.about}`)]
        : []),
    ...(ports("outputs").length ? ["Outputs:", ...ports("outputs").map((p) => `  ${p.name}: ${p.type}  ${p.about}`)] : []),
    ...(t.declares?.outputs ? ['It declares its own outputs too: "outputs": {"<name>": {"type": "text"}}'] : []),
    "Outcomes:",
    ...(typeof t.outcomes === "function" ? ["  (they depend on its params; the example's:)"] : []),
    ...outs.map((o) => `  ${o.name}${o.error ? " (error)" : ""}  ${o.about}`),
    ...(t.declares?.outcomes ? ['It declares its own outcomes too: "outcomes": ["bug", "question"]'] : []),
    ...(t.scope ? ['A scope: its graph is "nodes", and it ends by its "exits": {"<name>": ["<inner>.<outcome>"]}'] : []),
    "",
    ...t.examples.flatMap((e) => [`Example: ${e.about}`, JSON.stringify(e.node, null, 2), ""]),
    `Its params as JSON Schema: radar flow type ${typeRef(t)} --json`,
  ].join("\n");
}

/** A type's manifest as data, for --json and the editor. */
export const typeJson = (t: NodeType) => ({
  type: typeRef(t),
  id: t.id,
  version: t.version,
  kind: t.kind,
  title: t.title,
  summary: t.summary,
  category: t.category,
  keywords: t.keywords ?? [],
  use: t.use,
  avoid: t.avoid ?? null,
  params: Value.Clone(t.params),
  templates: t.templates ?? [],
  inputs: typeof t.inputs === "function" ? "any" : (t.inputs ?? []),
  outputs: typeof t.outputs === "function" ? "dynamic" : (t.outputs ?? []),
  declares: t.declares ?? {},
  outcomes: typeof t.outcomes === "function" ? "dynamic" : t.outcomes,
  effects: t.effects,
  timeout: t.timeout ?? null,
  scope: t.scope ?? null,
  trigger: t.trigger ? { manual: Boolean(t.trigger.manual), fires: Boolean(t.trigger.fire) } : null,
  examples: t.examples,
  deprecated: t.deprecated ?? null,
});
