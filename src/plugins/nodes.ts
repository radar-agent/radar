// The node types plugins add to workflows (`metadata.radar.nodes`; docs/plans/workflow-language.md, "Plugins that add
// node types"), offered through NODE_SOURCES while the plugin is switched on. A plugin's node never runs code inside
// Radar:
//
// - a command node runs the command its manifest names, found as `radar plugin run` finds it, with the plugin's
//   environment and settings (sensitive ones from the vault). It reads `{"params", "inputs", "run", "node"}` as JSON on
//   stdin and ends by the outcome its last line names (`{"outcome": …, "outputs": {…}}`), or `done` on exit 0 when it
//   names none. A workflow's author gives it values, never a command line: what runs is what the person installed.
// - a role node is core/agent with one of the plugin's roles fixed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TSchema } from "typebox";
import { detachedResult, printedOutcome, startDetached, stopDetached } from "../lib/detached.ts";
import type { Home } from "../lib/home.ts";
import { envUnattended } from "../lib/self.ts";
import type { Node } from "../lib/workflow-doc.ts";
import { type ExecCtx, NODE_API, type NodeType, newestType, type OutcomeSpec, type PortSpec } from "../nodes/types.ts";
import type { NodeDef } from "./manifest.ts";
import { listPlugins, type Plugin } from "./plugins.ts";
import { pluginEnv, resolveCommand } from "./run.ts";
import { commandWords } from "./runs.ts";

const FAILED = "failed";
const NO_PARAMS = { type: "object", properties: {}, additionalProperties: false } as unknown as TSchema;

const ports = (ps: NodeDef["inputs"]): PortSpec[] =>
  (ps ?? []).map((x) => ({
    name: x.name,
    type: x.type ?? "any",
    about: x.about,
    ...(x.required ? { required: true } : {}),
    ...(x.sensitive ? { sensitive: true } : {}),
  }));

const examples = (d: NodeDef) => (d.examples ?? []).map((e) => ({ about: e.about, node: e.node as unknown as Node }));

function commandNode(p: Plugin, d: NodeDef): NodeType {
  const named: OutcomeSpec[] = d.outcomes?.length ? d.outcomes : [{ name: "done", about: "it finished" }];
  return {
    id: `${p.name}/${d.name}`,
    version: d.version ?? 1,
    api: NODE_API,
    kind: "action",
    title: d.title,
    summary: d.summary,
    category: d.category ?? p.name,
    ...(d.keywords ? { keywords: d.keywords } : {}),
    use: d.use,
    ...(d.avoid ? { avoid: d.avoid } : {}),
    examples: examples(d),
    params: (d.params as TSchema | undefined) ?? NO_PARAMS,
    inputs: ports(d.inputs),
    outputs: ports(d.outputs),
    outcomes: [...named, { name: FAILED, about: "it exited otherwise, named no outcome it has, or couldn't start", error: true }],
    effects: d.effects ?? ["external"],
    timeout: d.timeout ?? "30m",
    start(x) {
      const plugin = listPlugins(x.home).find((q) => q.name === p.name);
      if (!plugin?.enabled) return { outcome: FAILED, error: `the ${p.name} plugin is switched off or gone (radar plugin)` };
      const words = commandWords(d.run ?? "");
      let env: NodeJS.ProcessEnv;
      try {
        env = pluginEnv({ db: x.db, home: x.home }, plugin, envUnattended(x.actor));
      } catch (e) {
        return { outcome: FAILED, error: (e as Error).message };
      }
      const argv = resolveCommand(x.home, plugin, words[0] ?? "", env);
      if (!argv) return { outcome: FAILED, error: `${p.name} has no command ${words[0]} (radar plugin show ${p.name})` };
      const dir = join(x.home.logs, "flows", x.run.id, `${x.node.id}-${x.node.exec}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "input.json"),
        JSON.stringify({
          params: x.params,
          inputs: x.inputs,
          run: { id: x.run.id, workflow: x.run.workflow, title: x.run.title },
          node: x.node.id,
        }),
      );
      const pid = startDetached(
        dir,
        [...argv, ...words.slice(1)],
        { ...env, RADAR_FLOW_RUN: x.run.id, RADAR_FLOW_NODE: x.node.id },
        "input.json",
      );
      return { job: { dir, pid } };
    },
    poll(_x, job) {
      const r = detachedResult(String(job.dir), Number(job.pid));
      if (r.state === "running") return null;
      if (r.state === "lost")
        return { outcome: FAILED, error: "it stopped without an exit code (Radar or the machine restarted?)", handoff: r.tail };
      if (r.tooLong) return { outcome: FAILED, error: r.tooLong, handoff: r.tail };
      const said = printedOutcome(r.out);
      if (said && named.some((o) => o.name === said.outcome)) return { outcome: said.outcome, outputs: said.outputs, handoff: r.tail };
      if (r.code === 0 && !said && named.some((o) => o.name === "done")) return { outcome: "done", handoff: r.tail };
      return {
        outcome: FAILED,
        error: said ? `it named ${said.outcome}, which isn't one of its outcomes` : `it exited by ${r.code}`,
        handoff: r.tail,
      };
    },
    cancel: (_x, job) => stopDetached(Number(job.pid)),
  };
}

function roleNode(p: Plugin, d: NodeDef): NodeType | null {
  const base = newestType("core/agent");
  if (!base?.start) return null;
  const role = (d.role as string).includes(":") ? (d.role as string) : `${p.name}:${d.role}`;
  const withRole = (x: ExecCtx): ExecCtx => ({ ...x, params: { ...x.params, role } });
  const start = base.start;
  const poll = base.poll;
  const cancel = base.cancel;
  return {
    ...base,
    id: `${p.name}/${d.name}`,
    version: d.version ?? 1,
    title: d.title,
    summary: `${d.summary} (an agent's ticket, run by the role ${role})`,
    category: d.category ?? p.name,
    keywords: d.keywords ?? [],
    use: d.use,
    ...(d.avoid ? { avoid: d.avoid } : {}),
    examples: examples(d),
    validate(n, c) {
      const own =
        n.params?.role !== undefined
          ? [{ path: "params.role", code: "role", message: `its role is ${role}, fixed by its type`, level: "error" as const }]
          : [];
      return [...own, ...(base.validate?.({ ...n, params: { ...n.params, role } }, c) ?? [])];
    },
    start: (x) => start(withRole(x)),
    ...(poll ? { poll: (x: ExecCtx, job: Record<string, unknown>) => poll(withRole(x), job) } : {}),
    ...(cancel
      ? { cancel: (x: ExecCtx, job: Record<string, unknown>, why: string, o?: { leave?: boolean }) => cancel(withRole(x), job, why, o) }
      : {}),
  };
}

/** The node types every switched-on plugin adds. A node whose manifest entry is wrong (both or neither of run and
 *  role) isn't offered: `radar plugin check` names what's wrong. */
export function pluginNodeTypes(home: Home): NodeType[] {
  return listPlugins(home)
    .filter((p) => p.enabled)
    .flatMap((p) =>
      (p.manifest.radar.nodes ?? []).flatMap((d) => {
        if (!d.run === !d.role) return [];
        const t = d.run ? commandNode(p, d) : roleNode(p, d);
        return t ? [t] : [];
      }),
    );
}
