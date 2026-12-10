// Radar's commands as typed tools (docs/plans/tools.md). A command that declares `tool` (src/cli/command.ts) is offered
// to agents through one MCP server, `radar`, as `mcp__radar__<name>`: the same command, with its arguments checked
// before it runs instead of guessed from `radar help`. A tool is an accelerator, never a requirement: every one runs
// exactly the `radar …` command an agent could type, is judged by the policy as that command, and agents keep the
// shell. Without this module no server is offered and nothing else changes.
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { Value } from "typebox/value";
import { flag } from "../cli/args.ts";
import { type Command, type CommandTool, defineCommand } from "../cli/command.ts";
import { commands } from "../cli/commands/index.ts";
import { openDb } from "../data/db.ts";
import { TOOL_GUARDS } from "../hook/guards.ts";
import { loadConfig } from "../lib/config.ts";
import { defaultHome, ensureHome } from "../lib/home.ts";
import { BIN, shq } from "../lib/self.ts";
import { RADAR_VERSION } from "../lib/version.ts";
import { type Call, decide } from "../policy/policy.ts";
import { loadRole } from "../roles/roles.ts";

/** The MCP server's name: its tools reach agents as `mcp__radar__<tool>`. */
export const SERVER = "radar";
/** How long one command may run before the call is answered as failed. */
const CALL_MS = 10 * 60_000;
/** The most of a command's output a tool call hands back. */
const MAX_OUT = 60_000;

type Tooled = Command & { tool: CommandTool };
/** A command's tool name: its words joined by `_` (`pr show` is `pr_show`). */
export const toolName = (c: Pick<Command, "name">) => c.name.replace(/ /g, "_");
/** Every command offered as a tool. */
export const tooled = (): Tooled[] => commands().filter((c): c is Tooled => !!c.tool && !c.hidden);

/** The words after `radar` that a call's arguments make: the command's name, each flag as `--name=value` (so a value
 *  starting with `--` stays a value), then its words after `--`. */
export function argvOf(c: Tooled, args: Record<string, unknown>): string[] {
  const pos = c.tool.pos ?? [];
  const flags: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (pos.includes(k) || v === undefined || v === null || v === false) continue;
    const f = `--${k.replace(/_/g, "-")}`;
    if (v === true) flags.push(f);
    else for (const x of Array.isArray(v) ? v : [v]) flags.push(`${f}=${String(x)}`);
  }
  const words = pos.flatMap((k) => {
    const v = args[k];
    return v === undefined || v === null || v === "" ? [] : (Array.isArray(v) ? v : [v]).map(String);
  });
  return [...c.name.split(" "), ...flags, ...(words.length ? ["--", ...words] : [])];
}

/** A word as the shell would take it: quoted only when it must be. The policy reads quoted text as text, never as a
 *  command (a note that mentions `git push` isn't a push), so a command's own words stay bare for its rules to see. */
const word = (w: string) => (/^[\w./:=@%+,#-]+$/.test(w) ? w : shq(w));

/** The tool a call names, as `mcp__radar__<tool>`, or null. */
const named = (name: string): Tooled | null => {
  const m = /^mcp__radar__(.+)$/.exec(name);
  return m ? (tooled().find((c) => toolName(c) === m[1]) ?? null) : null;
};

/** A call to one of Radar's tools as the shell command it runs, for the policy (CALL_AS); null for any other call. */
export function asShell(call: Call): Call | null {
  const c = named(call.name);
  if (!c) return null;
  // A flag's name stays bare and only its value is quoted (--why='…'), as a person would type it.
  const shell = (w: string) => {
    const f = /^(--[\w-]+=)(.*)$/s.exec(w);
    return f ? `${f[1]}${word(f[2] as string)}` : word(w);
  };
  return { tool: "bash", name: "Bash", input: { command: `radar ${argvOf(c, call.input).map(shell).join(" ")}` }, cwd: call.cwd };
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Answer = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): Answer => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/** Runs one tool call: its arguments checked against its schema, the command judged by the policy and the modules'
 *  guards as the agent's own shell command would be (a harness whose hook doesn't see MCP calls gets no way around
 *  them), then run as `radar …` with the run's environment. */
export function callTool(
  name: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
  run: (argv: string[]) => Promise<{ code: number; out: string }> = runRadar(env),
): Promise<Answer> {
  const c = tooled().find((x) => toolName(x) === name);
  if (!c) return Promise.resolve(text(`no tool ${name}: run \`radar help\` in the shell`, true));
  if (!Value.Check(c.tool.params, args)) {
    const why = [...Value.Errors(c.tool.params, args)]
      .slice(0, 3)
      .map((e) => `${e.instancePath || "/"} ${e.message}`)
      .join("; ");
    return Promise.resolve(text(`the arguments don't fit: ${why}`, true));
  }
  const home = ensureHome(defaultHome());
  const db = openDb(home.db);
  try {
    const role = loadRole(home, env.RADAR_ROLE || "lead");
    const cfg = loadConfig(home);
    const call = asShell({ tool: "other", name: `mcp__radar__${name}`, input: args, cwd: process.cwd() }) as Call;
    let d = decide(call, role, home, { attribution: cfg.attribution });
    const gc = { db, cfg, role, actor: `agent:${role.name}`, ticket: env.RADAR_TICKET ?? null };
    for (const g of TOOL_GUARDS.list()) {
      if (!d.allow) break;
      const reason = g.check?.(call, gc);
      if (reason) d = { allow: false, reason };
    }
    if (!d.allow) return Promise.resolve(text(`refused: ${d.reason}`, true));
  } finally {
    db.close();
  }
  return run(argvOf(c, args)).then(({ code, out }) => {
    const body = out.length > MAX_OUT ? `${out.slice(0, MAX_OUT)}\n… (${out.length - MAX_OUT} more characters)` : out;
    return text(body.trim() || (code ? `radar exited ${code}` : "done"), code !== 0);
  });
}

/** Runs `radar <argv>` in this process's environment (the run's: its home, role, ticket), its output and error together. */
const runRadar =
  (env: NodeJS.ProcessEnv) =>
  (argv: string[]): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => {
      execFile(process.execPath, [BIN, ...argv], { env, timeout: CALL_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, out: [stdout, stderr].filter((s) => s.trim()).join("\n") });
      });
    });

/** One MCP message's answer, or null for a notification. */
export async function answer(msg: Rpc, env: NodeJS.ProcessEnv = process.env): Promise<object | null> {
  if (msg.id === undefined || msg.id === null) return null;
  const ok = (result: object) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: String(msg.params?.protocolVersion ?? "2025-06-18"),
        capabilities: { tools: {} },
        serverInfo: { name: SERVER, version: RADAR_VERSION },
        instructions:
          "Radar's commands as tools: each runs the `radar` command of the same name, with its arguments checked first, under the same rules. The shell still works for anything here.",
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: tooled().map((c) => ({
          name: toolName(c),
          description: c.tool.doc,
          inputSchema: JSON.parse(JSON.stringify(c.tool.params)),
        })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return ok(await callTool(name, args, env));
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } };
  }
}

/** `radar tools serve`: the `radar` MCP server, over stdio, one JSON-RPC message per line. Started by an agent's harness
 *  (src/tools/module.ts gives it as an MCP server); never typed. */
export const toolsServe = defineCommand({
  name: "tools serve",
  hidden: true,
  context: null,
  run: async (a) => {
    // The run's role, ticket and home arrive in the server's environment; a flag stands in for a harness that drops it.
    const env = { ...process.env, ...(flag(a, "role") ? { RADAR_ROLE: flag(a, "role") } : {}) };
    const rl = createInterface({ input: process.stdin });
    const pending: Promise<void>[] = [];
    for await (const line of rl) {
      if (!line.trim()) continue;
      let msg: Rpc;
      try {
        msg = JSON.parse(line) as Rpc;
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } })}\n`);
        continue;
      }
      // Calls run side by side; each answer goes out when it's ready, under its own id.
      pending.push(
        answer(msg, env)
          .then((r) => void (r && process.stdout.write(`${JSON.stringify(r)}\n`)))
          .catch((e) => {
            if (msg.id !== undefined && msg.id !== null)
              process.stdout.write(
                `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: (e as Error).message } })}\n`,
              );
          }),
      );
    }
    await Promise.all(pending);
    return 0;
  },
});
