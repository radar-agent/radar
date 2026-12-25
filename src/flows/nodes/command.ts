// core/command: one of Radar's commands that agents have as a typed tool (`radar help` marks them; src/cli/tooled.ts),
// run with no model as the workflow run's author. Its arguments are the tool's, those written in params checked on
// save; each argument can also come from the run as an input of its own. When it starts, the command line they make is
// judged by the policy as the author's own shell command would be (the person's runs as the person's), then runs
// detached, so the conductor's pass never waits on it.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TObject } from "typebox";
import { Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { isPerson } from "../../lib/actor.ts";
import type { Config } from "../../lib/config.ts";
import { loadConfig } from "../../lib/config.ts";
import { detachedResult, startDetached, stopDetached } from "../../lib/detached.ts";
import type { Home } from "../../lib/home.ts";
import { BIN, envAs } from "../../lib/self.ts";
import { NODE_API, type NodeType, type PortSpec } from "../../nodes/types.ts";

const FAILED = "failed";

/** Radar's commands, as the CLI knows them (src/cli/tooled.ts), handed in by the flows module when it registers: the
 *  catalog of node types sits below the command line, so it never imports it. */
type Tooled = { name: string; tool: { params: TObject; pos?: string[] } };
export type CommandKit = {
  tooledNamed: (name: string) => Tooled | null;
  argsProblem: (name: string, args: Record<string, unknown>, o?: { partial?: boolean }) => string | null;
  judgeTooled: (
    c: { db: Db; home: Home; cfg: Config },
    who: { role: string; actor: string; ticket: string | null; cwd: string },
    name: string,
    args: Record<string, unknown>,
  ) => { argv: string[] } | { refused: string };
  argvOf: (name: string, args: Record<string, unknown>) => string[];
};
let kit: CommandKit | null = null;
export const useCommandKit = (k: CommandKit | null) => void (kit = k);
const named = (name: string): Tooled | null => kit?.tooledNamed(name) ?? null;
const PORT = /^[a-z][a-z0-9_]{0,39}$/;

type P = { command?: string; args?: Record<string, unknown> };
type Props = Record<string, { type?: unknown; description?: string; items?: { type?: unknown } }>;

const typeOf = (s: { type?: unknown; items?: { type?: unknown } }): string =>
  s.type === "string"
    ? "text"
    : s.type === "number" || s.type === "integer"
      ? "number"
      : s.type === "boolean"
        ? "bool"
        : s.type === "array"
          ? `list<${typeOf(s.items ?? {}) === "json" ? "json" : typeOf(s.items ?? {})}>`
          : "json";

/** An input for each of the command's arguments, besides `args`. */
const argInputs = (c: Tooled | null): PortSpec[] =>
  Object.entries(((c?.tool.params as { properties?: Props } | undefined)?.properties ?? {}) as Props)
    .filter(([k]) => PORT.test(k) && k !== "args")
    .map(([k, v]) => ({ name: k, type: typeOf(v), about: (v.description ?? `its ${k}`).slice(0, 200) }));

/** The role a run's author is judged as: an agent's own, the lead's for its session; null for the person. */
const roleOf = (actor: string): string | null =>
  isPerson(actor) ? null : (/^agent:([a-z0-9-]+)$/.exec(actor)?.[1] ?? /^human:[^ ]+ via ([a-z0-9-]+)$/.exec(actor)?.[1] ?? null);

export const commandNode: NodeType = {
  id: "core/command",
  version: 1,
  api: NODE_API,
  kind: "action",
  title: "Radar command",
  summary:
    "Runs one of Radar's commands that agents have as a tool, with no model, as the run's author: its arguments are the tool's (checked when saved), and the command is judged by the policy as the author's own would be.",
  category: "actions",
  keywords: ["radar", "command", "cli", "tool", "ticket", "note", "pr", "label"],
  use: "A step of Radar's own with no judgement in it: adding a note, labelling or moving a task, reading a pull request, without an agent.",
  avoid: "A shell command: use core/script. Work that needs judgement: use core/agent. Asking the person: use core/ask.",
  examples: [
    {
      about: "a note on a task, its text written by a core/text node before it",
      node: {
        type: "core/command@1",
        params: { command: "note", args: { id: "rd-1" } },
        inputs: { text: { from: "summary.text" } },
        after: ["summary.done"],
      },
    },
  ],
  params: Type.Object(
    {
      command: Type.String({ minLength: 1, description: "the command, as radar help names it (ticket add) or as its tool (ticket_add)" }),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "its arguments, as the tool takes them" })),
    },
    { additionalProperties: false },
  ),
  inputs: (n) => [
    { name: "args", type: "json", about: "arguments computed in the run, laid over params.args" },
    ...argInputs(named(String((n.params as P | undefined)?.command ?? ""))),
  ],
  outputs: [{ name: "text", type: "text", about: "what the command printed" }],
  outcomes: [
    { name: "done", about: "the command finished" },
    { name: FAILED, about: "the policy refused it, its arguments didn't fit, or it failed", error: true },
  ],
  effects: ["writes"],
  timeout: "10m",
  validate(n) {
    const p = (n.params ?? {}) as P;
    const c = named(p.command ?? "");
    if (!kit || !c)
      return [
        {
          path: "params.command",
          code: "command",
          message: `no command ${p.command} that agents have as a tool`,
          level: "error" as const,
          fix: "radar help lists Radar's commands; the ones agents have as tools take typed arguments",
        },
      ];
    const bad = kit.argsProblem(c.name, p.args ?? {}, { partial: true });
    return bad
      ? [{ path: "params.args", code: "param", message: `its arguments don't fit ${c.name}: ${bad}`, level: "error" as const }]
      : [];
  },
  start(x) {
    const p = x.params as P;
    const c = named(p.command ?? "");
    if (!kit || !c) return { outcome: FAILED, error: `no command ${p.command} that agents have as a tool` };
    const extra = x.inputs.args && typeof x.inputs.args === "object" ? (x.inputs.args as Record<string, unknown>) : {};
    const each = Object.fromEntries(argInputs(c).flatMap((i) => (x.inputs[i.name] !== undefined ? [[i.name, x.inputs[i.name]]] : [])));
    const args = { ...(p.args ?? {}), ...extra, ...each };
    const dir = join(x.home.logs, "flows", x.run.id, `${x.node.id}-${x.node.exec}`);
    mkdirSync(dir, { recursive: true });
    const role = roleOf(x.actor);
    // The person's own runs are theirs, as their terminal is; anyone else's are judged as their own shell command.
    const bad = kit.argsProblem(c.name, args);
    if (bad) return { outcome: FAILED, error: `its arguments don't fit ${c.name}: ${bad}` };
    if (role) {
      const j = kit.judgeTooled(
        { db: x.db, home: x.home, cfg: loadConfig(x.home) },
        { role, actor: x.actor, ticket: null, cwd: dir },
        c.name,
        args,
      );
      if ("refused" in j) return { outcome: FAILED, error: j.refused };
    }
    let env: NodeJS.ProcessEnv;
    try {
      env = { ...envAs(x.actor), RADAR_FLOW_RUN: x.run.id, RADAR_FLOW_NODE: x.node.id };
    } catch (e) {
      return { outcome: FAILED, error: (e as Error).message };
    }
    const pid = startDetached(dir, [process.execPath, BIN, ...kit.argvOf(c.name, args)], env);
    return { job: { dir, pid } };
  },
  poll(_x, job) {
    const r = detachedResult(String(job.dir), Number(job.pid));
    if (r.state === "running") return null;
    if (r.state === "lost") return { outcome: FAILED, error: "it stopped without an exit code (Radar or the machine restarted?)" };
    if (r.code !== 0)
      return {
        outcome: FAILED,
        error: r.tail.trim().split("\n").slice(-3).join(" ").slice(0, 500) || `it exited by ${r.code}`,
        handoff: r.tail,
      };
    if (r.tooLong) return { outcome: FAILED, error: r.tooLong, handoff: r.tail };
    return { outcome: "done", outputs: { text: r.out.trim() }, handoff: r.tail };
  },
  cancel: (_x, job) => stopDetached(Number(job.pid)),
};
