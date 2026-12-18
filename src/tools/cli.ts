// Radar's commands as typed tools (docs/plans/tools.md). A command that declares `tool` (src/cli/command.ts) is offered
// to agents through one MCP server, `radar`, as `mcp__radar__<name>`: the same command, with its arguments checked
// before it runs instead of guessed from `radar help`. A tool is an accelerator, never a requirement: every one runs
// exactly the `radar …` command an agent could type, is judged by the policy as that command, and agents keep the
// shell. Without this module no server is offered and nothing else changes.
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { flag } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { dispatch } from "../cli/dispatch.ts";
import { judgeTooled, shellLine, type Tooled, tooled, toolName } from "../cli/tooled.ts";
import { openDb } from "../data/db.ts";
import { loadConfig } from "../lib/config.ts";
import { defaultHome, ensureHome } from "../lib/home.ts";
import { BIN } from "../lib/self.ts";
import { codeStamp, RADAR_VERSION } from "../lib/version.ts";
import type { Call } from "../policy/policy.ts";

/** The MCP server's name: its tools reach agents as `mcp__radar__<tool>`. */
export const SERVER = "radar";
/** How long one command may run before the call is answered as failed. */
const CALL_MS = 10 * 60_000;
/** The most of a command's output a tool call hands back. */
const MAX_OUT = 60_000;

/** The tool a call names, as `mcp__radar__<tool>`, or null. */
const named = (name: string): Tooled | null => {
  const m = /^mcp__radar__(.+)$/.exec(name);
  return m ? (tooled().find((c) => toolName(c) === m[1]) ?? null) : null;
};

/** A call to one of Radar's tools as the shell command it runs, for the policy (CALL_AS); null for any other call. */
export function asShell(call: Call): Call | null {
  const c = named(call.name);
  return c ? { tool: "bash", name: "Bash", input: { command: shellLine(c, call.input) }, cwd: call.cwd } : null;
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Answer = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): Answer => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/** A call judged as the agent's own shell command would be (src/cli/tooled.ts): a harness whose hook doesn't see MCP
 *  calls gets no way around the policy. */
export function judgeCall(
  name: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): { argv: string[] } | { refused: string } {
  const home = ensureHome(defaultHome());
  const db = openDb(home.db);
  try {
    const role = env.RADAR_ROLE || "lead";
    return judgeTooled(
      { db, home, cfg: loadConfig(home) },
      { role, actor: `agent:${role}`, ticket: env.RADAR_TICKET ?? null, cwd: process.cwd() },
      name,
      args,
    );
  } finally {
    db.close();
  }
}

/** Runs `radar <argv>` as a new process, `input` on its stdin, with the run's environment: the code on disk now,
 *  whatever the caller was started from. Its output and error come back together. */
export type Fresh = (argv: string[], input?: string) => Promise<{ code: number; out: string }>;

const freshRadar =
  (env: NodeJS.ProcessEnv): Fresh =>
  (argv, input) =>
    new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [BIN, ...argv],
        { env, timeout: CALL_MS, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
          resolve({ code, out: [stdout, stderr].filter((s) => s.trim()).join("\n") });
        },
      );
      child.stdin?.end(input ?? "");
    });

/** The tools as `tools/list` gives them. */
const toolList = () =>
  tooled().map((c) => ({ name: toolName(c), description: c.tool.doc, inputSchema: JSON.parse(JSON.stringify(c.tool.params)) }));

export type AnswerOptions = {
  /** Where a call runs, and where the tool list comes from once this process's code is out of date. */
  fresh?: Fresh;
  /** Whether the code on disk is still the code this process runs. Absent: it is. */
  current?: () => boolean;
};

/** One MCP message's answer, or null for a notification. A call always runs in a fresh process (`radar tools call`), so
 *  the code on disk judges and runs it; the tool list is this process's own while that code is unchanged. */
export async function answer(msg: Rpc, env: NodeJS.ProcessEnv = process.env, o: AnswerOptions = {}): Promise<object | null> {
  if (msg.id === undefined || msg.id === null) return null;
  const fresh = o.fresh ?? freshRadar(env);
  const ok = (result: object) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: String(msg.params?.protocolVersion ?? "2025-06-18"),
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: SERVER, version: RADAR_VERSION },
        instructions:
          "Radar's commands as tools: each runs the `radar` command of the same name, with its arguments checked first, under the same rules. The shell still works for anything here.",
      });
    case "ping":
      return ok({});
    case "tools/list": {
      if (o.current?.() ?? true) return ok({ tools: toolList() });
      const r = await fresh(["tools", "list"]);
      if (r.code) throw new Error(`radar tools list failed: ${r.out}`);
      return ok({ tools: JSON.parse(r.out) as unknown });
    }
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const { code, out } = await fresh(["tools", "call"], JSON.stringify({ name, arguments: args }));
      const body = out.length > MAX_OUT ? `${out.slice(0, MAX_OUT)}\n… (${out.length - MAX_OUT} more characters)` : out;
      return ok(text(body.trim() || (code ? `radar exited ${code}` : "done"), code !== 0));
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } };
  }
}

export type ServeOptions = {
  input: Readable;
  output: Writable;
  env: NodeJS.ProcessEnv;
  fresh?: Fresh;
  /** What identifies the code on disk. Default: codeStamp. */
  stamp?: () => string;
};

/** The `radar` MCP server over stdio, one JSON-RPC message per line, until its input ends. It lives as long as the
 *  agent's session, so Radar may be updated under it, and it can't restart in place: a stdio server that exits is gone
 *  for the rest of the session. So it keeps no rule of its own: each call runs in a fresh process, and once the code
 *  on disk changes it lists the tools from there and tells the client they changed (`notifications/tools/list_changed`). */
export async function serve(o: ServeOptions): Promise<void> {
  const stamp = o.stamp ?? codeStamp;
  const started = stamp();
  let listed = started;
  const send = (m: object) => o.output.write(`${JSON.stringify(m)}\n`);
  const opts: AnswerOptions = { ...(o.fresh ? { fresh: o.fresh } : {}), current: () => stamp() === started };
  const pending: Promise<void>[] = [];
  for await (const line of createInterface({ input: o.input })) {
    if (!line.trim()) continue;
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } });
      continue;
    }
    const listing = msg.method === "tools/list" ? stamp() : null;
    // Calls run side by side; each answer goes out when it's ready, under its own id.
    pending.push(
      answer(msg, o.env, opts)
        .then((r) => {
          if (r) send(r);
          if (listing !== null) listed = listing;
          else if (msg.method === "tools/call" && stamp() !== listed) {
            listed = stamp();
            send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
          }
        })
        .catch((e) => {
          if (msg.id !== undefined && msg.id !== null)
            send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: (e as Error).message } });
        }),
    );
  }
  await Promise.all(pending);
}

/** `radar tools serve`: the `radar` MCP server (serve). Started by an agent's harness (src/tools/module.ts gives it as an
 *  MCP server); never typed. */
export const toolsServe = defineCommand({
  name: "tools serve",
  hidden: true,
  context: null,
  run: async (a) => {
    // The run's role, ticket and home arrive in the server's environment; a flag stands in for a harness that drops it.
    const env = { ...process.env, ...(flag(a, "role") ? { RADAR_ROLE: flag(a, "role") } : {}) };
    await serve({ input: process.stdin, output: process.stdout, env });
    return 0;
  },
});

/** `radar tools call`: one tool call, `{name, arguments}` as JSON on stdin, judged (judgeCall) and run as its command in
 *  this process. The server starts one per call; never typed. */
export const toolsCall = defineCommand({
  name: "tools call",
  hidden: true,
  context: null,
  run: async () => {
    let raw = "";
    for await (const chunk of process.stdin) raw += String(chunk);
    let call: { name?: unknown; arguments?: unknown };
    try {
      call = JSON.parse(raw) as typeof call;
    } catch {
      process.stderr.write("radar tools call takes {name, arguments} as JSON on its input\n");
      return 2;
    }
    const args = call.arguments && typeof call.arguments === "object" ? (call.arguments as Record<string, unknown>) : {};
    const j = judgeCall(String(call.name ?? ""), args);
    if ("refused" in j) {
      process.stderr.write(`${j.refused}\n`);
      return 1;
    }
    return dispatch(j.argv);
  },
});

/** `radar tools list`: the tools as `tools/list` gives them, as JSON, for a server whose own code is out of date. */
export const toolsList = defineCommand({
  name: "tools list",
  hidden: true,
  context: null,
  run: () => {
    process.stdout.write(`${JSON.stringify(toolList())}\n`);
    return 0;
  },
});
