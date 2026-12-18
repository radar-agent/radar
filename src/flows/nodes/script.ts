// core/script: commands run with no model, each checked by the policy first as the shell commands of the role it names
// are (src/policy/policy.ts), in a folder of the run's own under Radar's logs. It ends by named outcomes: `exits` maps
// exit codes to outcomes (`{"0": "done", "2": "handed-on"}`), or its last line of output is `{"outcome": …,
// "outputs": {…}}` naming one it declares; an exit nothing maps is `failed`. The commands run detached, so the
// conductor's pass never waits on them; a restart finds them by their exit file, or ends one whose process is gone as
// failed.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { loadConfig } from "../../lib/config.ts";
import type { Node } from "../../lib/workflow-doc.ts";
import { NODE_API, type NodeType, type OutcomeSpec } from "../../nodes/types.ts";
import { decide } from "../../policy/policy.ts";
import { loadRole } from "../../roles/roles.ts";

type ScriptP = { role: string; commands: string[]; exits?: Record<string, string> };

const FAILED = "failed";
const TAIL = 4000;

const exitsOf = (n: Node): Record<string, string> => (n.params?.exits as Record<string, string> | undefined) ?? { "0": "done" };

const outcomes = (n: Node): OutcomeSpec[] => {
  const named = [...new Set(Object.values(exitsOf(n)))];
  return [
    ...named.map((o) => ({
      name: o,
      about: `it exited by ${Object.entries(exitsOf(n))
        .filter(([, v]) => v === o)
        .map(([k]) => k)
        .join(" or ")}`,
    })),
    { name: FAILED, about: "a command was refused, or it exited by a code nothing names", error: true },
  ];
};

/** A process we started, still running. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The output's last lines, for the handoff and the error. */
const tail = (file: string): string => {
  if (!existsSync(file)) return "";
  const t = readFileSync(file, "utf8");
  return t.length > TAIL ? `…${t.slice(-TAIL)}` : t;
};

/** The outcome and outputs its last line of output names, when it's `{"outcome": …}`. */
function printed(out: string): { outcome: string; outputs: Record<string, unknown> } | null {
  const last = out.trimEnd().split("\n").at(-1)?.trim() ?? "";
  if (!last.startsWith("{")) return null;
  try {
    const v = JSON.parse(last) as { outcome?: unknown; outputs?: unknown };
    if (typeof v.outcome !== "string") return null;
    return { outcome: v.outcome, outputs: v.outputs && typeof v.outputs === "object" ? (v.outputs as Record<string, unknown>) : {} };
  } catch {
    return null;
  }
}

export const scriptNode: NodeType = {
  id: "core/script",
  version: 1,
  api: NODE_API,
  kind: "script",
  title: "Script",
  summary:
    "Runs commands with no model, each checked by the policy as its role's shell commands are; ends by the outcome its exit code (or its last line) names.",
  category: "work",
  keywords: ["shell", "command", "run", "check", "test", "lint"],
  use: "Work a model isn't needed for: running checks, calling a CLI, reading a file. Its inputs are in $RADAR_INPUTS (a JSON file).",
  avoid: "Commands that change a repo's code: an agent's ticket gets a checkout from the pool; this runs in a folder of its own.",
  examples: [
    {
      about: "a triage script whose exit 2 means a model should take over",
      node: {
        type: "core/script@1",
        params: { role: "triage-script", commands: ["./triage.sh"], exits: { "0": "blocked", "2": "handed-on" } },
      },
    },
  ],
  params: Type.Object(
    {
      role: Type.String({ minLength: 1, description: "the role whose policy checks its commands" }),
      commands: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description: "run in order; the first that fails ends it" }),
      exits: Type.Optional(
        Type.Record(Type.String({ pattern: "^\\d{1,3}$" }), Type.String({ pattern: "^[a-z][a-z0-9-]*$" }), {
          description: 'exit code → outcome; default {"0": "done"}',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  inputs: (n) => Object.keys(n.inputs ?? {}).map((name) => ({ name, type: "any", about: "a value it reads from $RADAR_INPUTS" })),
  declares: { outputs: true, outcomes: true },
  outcomes,
  effects: ["external"],
  timeout: "30m",
  validate(n, c) {
    const p = (n.params ?? {}) as Partial<ScriptP>;
    const out: { path: string; code: string; message: string; level: "error" }[] = [];
    if (Object.values(exitsOf(n)).includes(FAILED))
      out.push({
        path: "params.exits",
        code: "failed",
        message: "failed is what an exit nothing names ends by: name the outcome",
        level: "error",
      });
    if (p.role && c.home)
      try {
        loadRole(c.home, p.role);
      } catch (e) {
        out.push({ path: "params.role", code: "role", message: (e as Error).message, level: "error" });
      }
    return out;
  },
  start(x) {
    const p = x.params as ScriptP;
    const role = loadRole(x.home, p.role);
    const dir = join(x.home.logs, "flows", x.run.id, `${x.node.id}-${x.node.exec}`);
    mkdirSync(dir, { recursive: true });
    const cfg = loadConfig(x.home);
    for (const command of p.commands) {
      const d = decide({ tool: "bash", name: "Bash", input: { command }, cwd: dir }, role, x.home, {
        attribution: cfg.attribution,
        stage: null,
      });
      if (!d.allow) return { outcome: FAILED, error: `\`${command}\` was refused: ${d.reason}` };
    }
    writeFileSync(join(dir, "inputs.json"), JSON.stringify(x.inputs));
    writeFileSync(join(dir, "run.sh"), `set -e\n${p.commands.join("\n")}\n`);
    const child = spawn("sh", ["-c", "sh ./run.sh > out.log 2>&1; echo $? > exit.code"], {
      cwd: dir,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, RADAR_INPUTS: join(dir, "inputs.json"), RADAR_FLOW_RUN: x.run.id, RADAR_FLOW_NODE: x.node.id },
    });
    child.unref();
    return { job: { dir, pid: child.pid ?? 0 } };
  },
  poll(x, job) {
    const dir = String(job.dir);
    const codeFile = join(dir, "exit.code");
    if (!existsSync(codeFile)) {
      if (alive(Number(job.pid))) return null;
      return {
        outcome: FAILED,
        error: "its commands stopped without an exit code (Radar or the machine restarted?)",
        handoff: tail(join(dir, "out.log")),
      };
    }
    const code = readFileSync(codeFile, "utf8").trim();
    const out = tail(join(dir, "out.log"));
    const named = exitsOf(x.def)[String(Number(code))];
    const said = printed(out);
    const mine = new Set([...Object.values(exitsOf(x.def)), ...(x.def.outcomes ?? [])]);
    if (said && mine.has(said.outcome)) return { outcome: said.outcome, outputs: said.outputs, handoff: out };
    if (named) return { outcome: named, outputs: said?.outputs ?? {}, handoff: out };
    return { outcome: FAILED, error: `it exited by ${code}, which no outcome names`, handoff: out };
  },
  cancel(_x, job) {
    const pid = Number(job.pid);
    if (pid && alive(pid))
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        /* it ended meanwhile */
      }
  },
};
