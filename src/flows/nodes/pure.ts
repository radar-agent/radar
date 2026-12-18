// The node types that only compute (docs/plans/workflow-language.md, "The core node types"): values from expressions
// over what came before (core/compute), and text from a template (core/text). They read nothing outside the run and
// change nothing, so a dry run runs them for real.

import { Type } from "typebox";
import { evaluate } from "../../lib/expr.ts";
import { fits, NODE_API, type NodeType, type PortSpec, valueType } from "../../nodes/types.ts";

type Value = { expr: string; type: string; about?: string; sensitive?: boolean };
const valuesOf = (n: { params?: Record<string, unknown> }) => (n.params?.values ?? {}) as Record<string, Value>;

export const computeNode: NodeType = {
  id: "core/compute",
  version: 1,
  api: NODE_API,
  kind: "pure",
  title: "Compute",
  summary:
    "Values from expressions over what came before: a count, a flag, a list picked out of an output. Each is an output of its declared type.",
  category: "control",
  keywords: ["expression", "calculate", "value", "transform", "pick", "count"],
  use: "Shaping a value for the next node: a number from a result, a yes-or-no from several, items picked out of a list.",
  avoid: "Choosing a path: use core/switch, whose cases are its outcomes.",
  examples: [
    {
      about: "how urgent a report is, and whether it needs a person",
      node: {
        type: "core/compute@1",
        params: {
          values: {
            score: { expr: "length(triage.affected) * if(triage.severity == 'high', 3, 1)", type: "number" },
            person: { expr: "triage.severity == 'high' and length(triage.affected) > 10", type: "bool" },
          },
        },
        after: ["triage.bug"],
      },
    },
  ],
  params: Type.Object(
    {
      values: Type.Record(
        Type.String({ pattern: "^[a-z][a-z0-9_-]*$" }),
        Type.Object(
          {
            expr: Type.String({ minLength: 1, description: "an expression over the run (radar flow guide has the language)" }),
            type: Type.String({ minLength: 1, description: "its value type: text, number, bool, list<…>, json" }),
            about: Type.Optional(Type.String()),
            sensitive: Type.Optional(Type.Boolean({ description: "it carries what a sensitive value did" })),
          },
          { additionalProperties: false },
        ),
        { minProperties: 1, description: "each output, by name: its expression and type" },
      ),
    },
    { additionalProperties: false },
  ),
  exprs: (n) => Object.entries(valuesOf(n)).map(([k, v]) => ({ path: `values.${k}.expr`, expr: v.expr })),
  outputs: (n): PortSpec[] =>
    Object.entries(valuesOf(n)).map(([name, v]) => ({
      name,
      type: v.type,
      about: v.about ?? v.expr,
      ...(v.sensitive ? { sensitive: true } : {}),
    })),
  outcomes: [
    { name: "done", about: "every value was computed and is of its type" },
    { name: "failed", about: "a value couldn't be computed, or isn't of its type", error: true },
  ],
  effects: ["pure"],
  validate: (n) =>
    Object.entries(valuesOf(n))
      .filter(([, v]) => !valueType(v.type))
      .map(([k, v]) => ({
        path: `params.values.${k}.type`,
        code: "value-type",
        message: `no value type ${v.type}`,
        level: "error" as const,
        fix: "radar flow types --values lists them; a list of one is list<type>",
      })),
  start: (x) => {
    const outputs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valuesOf(x.def))) {
      let value: unknown;
      try {
        value = evaluate(v.expr, x.lookup, { now: x.now });
      } catch (e) {
        return { outcome: "failed", error: `${k}: ${(e as Error).message}` };
      }
      if (!fits(value, v.type)) return { outcome: "failed", error: `${k} is ${JSON.stringify(value)?.slice(0, 120)}, not ${v.type}` };
      outputs[k] = value;
    }
    return { outcome: "done", outputs };
  },
};

export const textNode: NodeType = {
  id: "core/text",
  version: 1,
  api: NODE_API,
  kind: "pure",
  title: "Text",
  summary: "Text from a template over what came before: a message, a title, a summary to hand on.",
  category: "control",
  keywords: ["template", "message", "format", "string", "compose"],
  use: "Writing text once for several nodes to use, or a message a later node sends.",
  avoid: "Text a single node needs: give that node the template.",
  examples: [
    {
      about: "the note a reply node sends",
      node: {
        type: "core/text@1",
        params: { template: "Thanks: we found it ({fix.summary}) and the fix ships today." },
        after: ["fix.done"],
      },
    },
  ],
  params: Type.Object(
    { template: Type.String({ minLength: 1, description: "the text, with {node.output} and {run.title} filled in" }) },
    { additionalProperties: false },
  ),
  templates: ["template"],
  outputs: [{ name: "text", type: "text", about: "the template, filled in" }],
  outcomes: [{ name: "done", about: "it's written" }],
  effects: ["pure"],
  start: (x) => ({ outcome: "done", outputs: { text: String(x.params.template) } }),
};
