// A workflow as text, for whoever reads it to change it (docs/plans/workflow-language.md, "Reading"): the nodes of each
// graph in the order they can run, one line each, with what starts it and where each of its outcomes goes, scopes
// indented under their node. Numbers, when given, go beside each node, so the place to change shows up in the reading.

import { type Doc, type Node, splitPort, walk } from "../lib/workflow-doc.ts";
import { nodeType, outcomesOf } from "./types.ts";

const short = (v: unknown): string | null => {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "string")
    return v.length <= 40 && !v.includes("\n") ? (/\s/.test(v) ? JSON.stringify(v) : v) : `"${v.slice(0, 37).replace(/\n/g, " ")}…"`;
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.length <= 4 ? v.join(",") : `${v.length} items`;
  return null;
};

/** A node's params in a few words: `role=coder title="Fix the client"`. */
export const paramsText = (n: Node, max = 4): string =>
  Object.entries(n.params ?? {})
    .map(([k, v]) => [k, short(v)] as const)
    .filter(([, v]) => v !== null)
    .slice(0, max)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");

/** The nodes of one graph in an order they can run: each after everything it starts after, in the order written. */
export function runOrder(nodes: Record<string, Node>): string[] {
  const ids = Object.keys(nodes);
  const done = new Set<string>();
  const out: string[] = [];
  while (out.length < ids.length) {
    const next = ids.find(
      (id) =>
        !done.has(id) &&
        (nodes[id]?.after ?? []).every((p) => done.has(splitPort(p)?.node ?? "") || !((splitPort(p)?.node ?? "") in nodes)),
    );
    const pick = next ?? ids.find((id) => !done.has(id));
    if (!pick) break;
    done.add(pick);
    out.push(pick);
  }
  return out;
}

/** Where each outcome of a node goes: the nodes that start after it, or an end. */
function routes(d: Doc, graph: Record<string, Node>, exits: Record<string, string[]>, id: string, n: Node): string {
  const t = nodeType(n.type);
  const outs = t ? outcomesOf(t, n, { doc: d }).map((o) => o.name) : [];
  const parts = outs.map((o) => {
    const port = `${id}.${o}`;
    const to = [
      ...Object.entries(graph)
        .filter(([, x]) => x.after?.includes(port))
        .map(([k]) => k),
      ...Object.entries(exits)
        .filter(([, ps]) => ps.includes(port))
        .map(([e]) => `end:${e}`),
    ];
    return `${o}→${to.length ? to.join(",") : "(stuck)"}`;
  });
  return parts.join("  ");
}

export type ViewOptions = {
  /** Words to put beside each node, by id (its numbers). */
  numbers?: Record<string, string>;
  /** A first line (its name, version and alias). */
  header?: string;
};

/** The whole workflow as text. */
export function viewDoc(d: Doc, o: ViewOptions = {}): string {
  const lines: string[] = [];
  lines.push(o.header ?? d.title);
  if (o.header) lines.push(`  ${d.title}`);
  if (d.about) lines.push(`  ${d.about}`);
  if (d.goal) {
    const m = d.goal.metric;
    lines.push(
      `  goal: ${d.goal.about}${m ? ` (${m.name}: ${m.ends ? `ending at ${m.ends.join(" or ")}` : m.measure}, want ${m.want}${m.target !== undefined ? `, target ${m.target}` : ""})` : ""}`,
    );
    for (const g of d.goal.guardrails ?? [])
      lines.push(
        `  guardrail: ${g.name} (${g.ends ? `ending at ${g.ends.join(" or ")}` : g.measure}, want ${g.want}${g.limit !== undefined ? `, limit ${g.limit}` : ""})`,
      );
  }
  if (Object.keys(d.inputs ?? {}).length)
    lines.push(
      `  inputs: ${Object.entries(d.inputs ?? {})
        .map(
          ([k, v]) =>
            `${k}${v.type ? `:${v.type}` : ""}${v.default !== undefined ? `=${JSON.stringify(v.default)}` : ""}${v.sensitive ? " (sensitive)" : ""}`,
        )
        .join(", ")}`,
    );
  lines.push(
    `  ends: ${
      Object.entries(d.ends)
        .map(([k, ps]) => `${k} ← ${ps.join(" | ")}`)
        .join("; ") || "none"
    }`,
  );
  lines.push("");
  const graph = (nodes: Record<string, Node>, exits: Record<string, string[]>, indent: string) => {
    const order = runOrder(nodes);
    const width = Math.min(24, Math.max(...order.map((id) => id.length)));
    for (const id of order) {
      const n = nodes[id] as Node;
      const head = [
        `${indent}${id.padEnd(width)}  ${n.type}`,
        paramsText(n),
        n.title ? `"${n.title}"` : "",
        n.after?.length
          ? `after ${typeof n.join === "object" ? `${n.join.n} of ` : ""}${n.after.join(n.join === "all" ? " & " : typeof n.join === "object" ? ", " : " | ")}`
          : "",
        n.policy?.timeout ? `timeout ${n.policy.timeout}` : "",
        n.policy?.retry ? `retry ${n.policy.retry.max}×${n.policy.retry.on ? ` on ${n.policy.retry.on.join(",")}` : ""}` : "",
        Object.keys(n.outputs ?? {}).length
          ? `outputs ${Object.entries(n.outputs ?? {})
              .map(([k, v]) => `${k}:${v.type}`)
              .join(",")}`
          : "",
      ]
        .filter(Boolean)
        .join("  ");
      lines.push(head);
      const ins = Object.entries(n.inputs ?? {}).map(
        ([k, b]) =>
          `${k}=${"from" in b ? b.from : "expr" in b ? `(${b.expr})` : "template" in b ? JSON.stringify(b.template) : JSON.stringify(b.value)}`,
      );
      if (ins.length) lines.push(`${indent}${" ".repeat(width)}  in: ${ins.join("  ")}`);
      lines.push(`${indent}${" ".repeat(width)}  ⇒ ${routes(d, nodes, exits, id, n)}`);
      if (o.numbers?.[id]) lines.push(`${indent}${" ".repeat(width)}  ${o.numbers[id]}`);
      if (n.nodes) graph(n.nodes, n.exits ?? {}, `${indent}    `);
    }
  };
  graph(d.nodes, d.ends, "  ");
  return lines.join("\n");
}

/** Every node id with its type, in document order: for listings. */
export const nodeList = (d: Doc) => walk(d.nodes).map((x) => ({ id: x.id, type: x.node.type, scope: x.scope }));
