// The node types that give work to someone: an agent's ticket (core/agent) and a question for the person or the lead
// (core/ask). Each files its work as whoever started the run, so the queue's rules apply as if they had filed it
// (autonomy, holds, the review gate, PR follow-through), and waits for it.

import { type TSchema, Type } from "typebox";
import type { Actor } from "../../data/db.ts";
import { event } from "../../data/db.ts";
import * as ticketsTable from "../../data/tables/tickets.ts";
import { readReply } from "../../harness/reply.ts";
import { createAsk, getAsk, withdrawAsk } from "../../inbox/asks.ts";
import type { Node } from "../../lib/workflow-doc.ts";
import { type Ended, type ExecCtx, NODE_API, type NodeType, type OutcomeSpec } from "../../nodes/types.ts";
import { PR_WORK, statesOf, TICKET_WORK } from "../../prs/work-types.ts";
import { loadRole } from "../../roles/roles.ts";
import { handBackClaimed } from "../../tasks/finish.ts";
import { stageDef } from "../../tasks/stages.ts";
import { parseStory, setStory } from "../../tasks/story.ts";
import { createTicket, setStatus } from "../../tasks/tickets.ts";

/** A result a worker reported: the last `Result: <name>` line of its handoff that names one of `results`. */
export function resultOf(handoff: string, results: string[]): string | null {
  let got: string | null = null;
  for (const m of handoff.matchAll(/^\s*\**result(?::\**|\**:)\s*`?([a-z0-9][a-z0-9-]*)`?\s*\.?\s*$/gim)) {
    const r = (m[1] as string).toLowerCase();
    if (results.includes(r)) got = r;
  }
  return got;
}

const SCHEMA: Record<string, () => TSchema> = {
  text: () => Type.String(),
  number: () => Type.Number(),
  bool: () => Type.Boolean(),
  list: () => Type.Array(Type.String()),
};

/** The values a worker reported: the first JSON object in its handoff with every declared output, each of its type;
 *  null when there's none. */
export function outputOf(handoff: string, spec: Record<string, { type: string }>): Record<string, unknown> | null {
  const schema = Type.Object(Object.fromEntries(Object.entries(spec).map(([k, d]) => [k, (SCHEMA[d.type] ?? (() => Type.Unknown()))()])));
  const r = readReply(schema, { text: handoff });
  if (!r.ok) return null;
  const v = r.value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(spec).map((k) => [k, v[k]]));
}

const WORDS: Record<string, string> = {
  text: "text",
  number: "a number",
  bool: "true or false",
  list: "a list of text",
  json: "any JSON value",
};

/** The states a ticket node may end early by: any ticket's or pull request's. */
const STATES = [...TICKET_WORK.states, ...PR_WORK.states].map((s) => s.id);

const NO_OUTPUT = "no-output";

const AgentParams = Type.Object(
  {
    title: Type.String({ minLength: 1, description: "the ticket's title (a template: {run.title}, {triage.severity})" }),
    brief: Type.Optional(Type.String({ description: "what to do (a template)" })),
    role: Type.Optional(
      Type.String({ description: "the role that does it; without one, the stage's (and the workflows module's choice)" }),
    ),
    stage: Type.Optional(Type.String({ description: "the stage it runs as: build, research, plan, …" })),
    repo: Type.Optional(
      Type.Union([Type.String(), Type.Null()], { description: "its repo (a template); null: none; without it, the run's" }),
    ),
    labels: Type.Optional(Type.Array(Type.String())),
    parent: Type.Optional(Type.String({ description: "the ticket it's part of (a template): an epic, a customer's case" })),
    story: Type.Optional(
      Type.String({ description: "its story for people (a template): a summary, then ## Why, ## Scope… (radar story)" }),
    ),
    on: Type.Optional(
      Type.Array(Type.String(), {
        description: "ticket or PR states that end it early, tried in order (handed-back, conflict, failing, …)",
      }),
    ),
  },
  { additionalProperties: false },
);

const agentOutcomes = (n: Node): OutcomeSpec[] => {
  const on = (n.params?.on as string[] | undefined) ?? [];
  return [
    { name: "done", about: "the work is over: its ticket done (with a repo, once its PR merged); without a repo, once handed back" },
    { name: "cancelled", about: "its ticket was cancelled", error: true },
    ...on.map((s) => ({ name: s, about: `its ticket or PR is ${s}` })),
    ...(Object.keys(n.outputs ?? {}).length
      ? [{ name: NO_OUTPUT, about: "its worker didn't report the values it declares", error: true }]
      : []),
  ];
};

/** A ticket's brief: its own words, what the run is for, what came before, and how to report a result and values. */
function briefFor(x: ExecCtx, own: string): string {
  const results = x.def.outcomes ?? [];
  const output = Object.entries(x.def.outputs ?? {});
  const inputs = Object.entries(x.inputs);
  return [
    own.trim(),
    "---",
    `This is "${x.node.title}" (${x.node.id}) in the ${x.run.workflow} workflow (run ${x.run.id}): ${x.run.title}.`,
    x.run.brief.trim(),
    x.handedOn.trim() && x.handedOn.trim() !== x.run.brief.trim() ? `What came before handed on:\n\n${x.handedOn.trim()}` : "",
    inputs.length
      ? `What it gives you:\n\n${inputs.map(([k, v]) => `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n")}`
      : "",
    results.length
      ? `How this comes out decides where the workflow goes next. End your handoff with one line naming it: \`Result: <${results.join(" | ")}>\`.`
      : "",
    output.length
      ? `Later steps read values from you. Put them in your handoff as one JSON block:\n\n\`\`\`json\n{${output.map(([k]) => `"${k}": …`).join(", ")}}\n\`\`\`\n\n${output.map(([k, d]) => `- \`${k}\`: ${WORDS[d.type] ?? d.type}${d.fields?.length ? `, each an object with ${d.fields.map((f) => `"${f}"`).join(", ")}` : ""}${d.about ? ` (${d.about})` : ""}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const agentNode: NodeType = {
  id: "core/agent",
  version: 1,
  api: NODE_API,
  kind: "agent",
  title: "Agent",
  summary:
    "Files a ticket for an agent (a role, a stage, a brief) and waits for its work: ends when it's done, or by the result its worker names.",
  category: "work",
  keywords: ["ticket", "task", "worker", "role", "build", "research"],
  use: "Any step a model does: research, triage, building a change, writing a reply. Declare `outcomes` for the results its worker chooses between, and `outputs` for values later nodes read.",
  avoid: "Work no model needs (running checks, a fixed command): use core/script.",
  examples: [
    {
      about: "triage a report into one of three results, with a severity later nodes read",
      node: {
        type: "core/agent@1",
        params: {
          title: "Triage: {run.title}",
          brief: "Decide whether this is a bug, a question or noise, and how bad.",
          stage: "research",
        },
        outcomes: ["bug", "question", "noise"],
        outputs: { severity: { type: "text" } },
        after: ["start.fired"],
      },
    },
  ],
  params: AgentParams,
  templates: ["title", "brief", "repo", "parent", "story"],
  outputs: [
    { name: "ticket", type: "text", about: "its ticket's id" },
    { name: "result", type: "text", about: "the result its worker named, when it names one" },
  ],
  declares: { outputs: true, outcomes: true },
  outcomes: agentOutcomes,
  effects: ["writes", "spends"],
  timeout: "7d",
  validate(n, c) {
    const out: { path: string; code: string; message: string; level: "error" | "warning"; fix?: string }[] = [];
    const p = (n.params ?? {}) as { role?: string; stage?: string; on?: string[] };
    for (const [i, s] of (p.on ?? []).entries())
      if (!STATES.includes(s))
        out.push({
          path: `params.on.${i}`,
          code: "state",
          message: `${s} isn't a ticket's or PR's state`,
          level: "error",
          fix: "radar workflow states lists them",
        });
    if (p.stage && !stageDef(p.stage))
      out.push({ path: "params.stage", code: "stage", message: `there's no stage ${p.stage}`, level: "error" });
    if (p.role && c.home)
      try {
        loadRole(c.home, p.role);
      } catch (e) {
        out.push({ path: "params.role", code: "role", message: (e as Error).message, level: "error", fix: "radar role lists the roles" });
      }
    for (const r of n.outcomes ?? [])
      if (agentOutcomes(n).some((o) => o.name === r))
        out.push({
          path: "outcomes",
          code: "outcome",
          message: `${r} is one of its own outcomes already: name a result that isn't`,
          level: "error",
        });
    return out;
  },
  start(x) {
    const p = x.params as {
      title: string;
      brief?: string;
      role?: string;
      stage?: string;
      repo?: string | null;
      labels?: string[];
      parent?: string;
      story?: string;
    };
    const repo = p.repo === undefined ? x.run.repo : p.repo === null || p.repo === "" ? null : p.repo;
    const t = createTicket(x.db, x.actor, {
      title: p.title,
      brief: briefFor(x, p.brief ?? ""),
      repo,
      stream: x.run.stream,
      role: p.role ?? null,
      stage: p.stage ?? null,
      labels: [...new Set([`flow:${x.run.workflow}`, ...(p.labels ?? [])])],
      status: "todo",
      ...(p.parent?.trim() ? { parent: p.parent.trim() } : {}),
    });
    // A story that can't be kept (one naming Radar's ids) leaves the ticket to its brief: the work still runs.
    if (p.story?.trim())
      try {
        setStory(x.db, x.actor as Actor, t.id, parseStory(p.story));
      } catch {}
    event(x.db, x.actor, "flow_ticket", t.id, { run: x.run.id, node: x.node.id });
    return { job: { ticket: t.id } };
  },
  poll(x, job) {
    const id = String(job.ticket);
    const t = ticketsTable.get(x.db, id);
    if (!t) return { outcome: "cancelled", error: `its ticket ${id} is gone`, outputs: { ticket: id } };
    const states = statesOf(x.db, id);
    const on = ((x.params.on as string[] | undefined) ?? []).find((s) => states.includes(s));
    const handedBack = states.includes("handed-back");
    const over = t.status === "done" || t.status === "cancelled" || (handedBack && !t.repo);
    if (!on && !over) return null;
    const handoff = t.handoff.trim();
    const base = { ticket: id };
    if (!on && t.status === "cancelled") return { outcome: "cancelled", error: `its ticket ${id} was cancelled`, outputs: base, handoff };
    const result = resultOf(handoff, x.def.outcomes ?? []);
    const spec = x.def.outputs ?? {};
    const values = Object.keys(spec).length ? outputOf(handoff, spec) : {};
    // Research handed back goes on as this node's handoff, so its ticket is done; one with a repo waits for its PR.
    if (!on && t.status === "review" && !t.repo)
      setStatus(x.db, x.actor as Actor, id, "done", { reason: `the ${x.run.workflow} workflow (${x.run.id}) took its handoff on` });
    const outputs = { ...base, ...(result ? { result } : {}), ...(values ?? {}) };
    if (on) return { outcome: on, outputs, handoff };
    if (values === null) return { outcome: NO_OUTPUT, error: "its worker didn't report the values it declares", outputs, handoff };
    return { outcome: result ?? "done", outputs, handoff } satisfies Ended;
  },
  cancel(x, job, why, o) {
    if (o?.leave) return;
    const id = String(job.ticket);
    const t = ticketsTable.get(x.db, id);
    if (!t) return;
    const reason = `the ${x.run.workflow} workflow (${x.run.id}) moved on without it: ${why}`;
    if (t.status === "todo" || t.status === "backlog") setStatus(x.db, x.actor as Actor, id, "cancelled", { reason });
    else if (t.status === "in_progress" && t.claimed_by && x.wc)
      handBackClaimed(x.wc, x.actor as Actor, id, "cancelled", { handoff: reason });
  },
};

const AskParams = Type.Object(
  {
    question: Type.String({ minLength: 1, description: "the question (a template)" }),
    why: Type.Optional(Type.String({ description: "why it's asked, and what each answer leads to (a template)" })),
    options: Type.Array(
      Type.Object(
        {
          outcome: Type.String({ pattern: "^[a-z][a-z0-9-]*$", description: "the outcome choosing it ends by" }),
          choice: Type.String({ minLength: 1 }),
          cost: Type.Optional(Type.String()),
          risk: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 9 },
    ),
    recommend: Type.Optional(Type.String({ description: "the outcome of the option recommended" })),
    for: Type.Optional(Type.Union([Type.Literal("person"), Type.Literal("lead")])),
  },
  { additionalProperties: false },
);

type AskP = {
  question: string;
  why?: string;
  options: { outcome: string; choice: string; cost?: string; risk?: string }[];
  recommend?: string;
  for?: "person" | "lead";
};

export const askNode: NodeType = {
  id: "core/ask",
  version: 1,
  api: NODE_API,
  kind: "human",
  title: "Ask",
  summary: "Asks the person (or the lead) a question in the inbox and ends by the option they choose.",
  category: "people",
  keywords: ["approve", "approval", "question", "decide", "inbox", "human"],
  use: "A decision that's a person's: an approval before something goes out, a choice between ways forward.",
  avoid: "A question an agent can answer from what it has: let that agent decide, with declared results.",
  examples: [
    {
      about: "an approval before a reply goes to a customer",
      node: {
        type: "core/ask@1",
        params: {
          question: "Send this reply to the customer?",
          why: "{answer.reply}",
          options: [
            { outcome: "send", choice: "Send it" },
            { outcome: "rewrite", choice: "Rewrite it" },
          ],
          recommend: "send",
        },
        after: ["answer.done"],
        policy: { timeout: "2d" },
      },
    },
  ],
  params: AskParams,
  templates: ["question", "why"],
  outputs: [
    { name: "answer", type: "text", about: "the answer, in words" },
    { name: "by", type: "text", about: "who answered" },
  ],
  outcomes: (n) => [
    ...((n.params?.options as AskP["options"] | undefined) ?? []).map((o) => ({ name: o.outcome, about: `answered: ${o.choice}` })),
    { name: "answered", about: "answered in words, without choosing an option" },
    { name: "withdrawn", about: "the question was withdrawn", error: true },
  ],
  effects: ["writes"],
  timeout: "3d",
  validate(n) {
    const p = (n.params ?? {}) as Partial<AskP>;
    const out: { path: string; code: string; message: string; level: "error" | "warning" }[] = [];
    const names = (p.options ?? []).map((o) => o.outcome);
    names.forEach((o, i) => {
      if (names.indexOf(o) !== i)
        out.push({ path: `params.options.${i}.outcome`, code: "duplicate", message: `two options end by ${o}`, level: "error" });
      if (o === "answered" || o === "withdrawn" || o === "timed-out")
        out.push({
          path: `params.options.${i}.outcome`,
          code: "reserved",
          message: `${o} is an outcome of every question already`,
          level: "error",
        });
    });
    if (p.recommend && !names.includes(p.recommend))
      out.push({ path: "params.recommend", code: "recommend", message: `no option ends by ${p.recommend}`, level: "error" });
    return out;
  },
  start(x) {
    const p = x.params as AskP;
    const rec = p.recommend ? p.options.findIndex((o) => o.outcome === p.recommend) : -1;
    const ask = createAsk(x.db, x.actor as Actor, {
      question: p.question,
      why: [
        p.why,
        `"${x.node.title}" in the ${x.run.workflow} workflow (run ${x.run.id}): ${x.run.title}. Your answer decides where it goes next.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      options: p.options.map((o) => ({ choice: o.choice, ...(o.cost ? { cost: o.cost } : {}), ...(o.risk ? { risk: o.risk } : {}) })),
      recommend: rec >= 0 ? rec : null,
      for: p.for ?? "person",
      context: [`flow-run:${x.run.id}`],
    });
    return { job: { ask: ask.id } };
  },
  poll(x, job) {
    const a = getAsk(x.db, String(job.ask));
    if (!a) return { outcome: "withdrawn", error: "its question is gone" };
    if (a.status === "withdrawn") return { outcome: "withdrawn", error: a.answer ?? "it was withdrawn" };
    if (a.status !== "answered") return null;
    const p = x.params as AskP;
    const chosen = a.choice !== null && a.choice !== undefined ? p.options[a.choice] : undefined;
    const by = a.answered_by ?? "the person";
    return {
      outcome: chosen?.outcome ?? "answered",
      outputs: { answer: a.answer ?? chosen?.choice ?? "", by },
      handoff: `${by} answered "${a.question}": ${a.answer ?? chosen?.choice ?? ""}`,
    };
  },
  cancel(x, job, why) {
    const a = getAsk(x.db, String(job.ask));
    if (a?.status === "open") withdrawAsk(x.db, x.actor as Actor, a.id, `the ${x.run.workflow} workflow (${x.run.id}) moved on: ${why}`);
  },
};
