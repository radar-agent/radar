// Radar's commands as typed tools (src/tools/): one MCP server, `radar`, offering the commands that declare `tool`.
// A tool call is the command it runs: judged by the policy as that shell command, run as that command, never allowed
// more. Taking the module out leaves agents their shell (pnpm check:removable checks the rest still works).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { mcpFor } from "../src/harness/mcp.ts";
import { BIN } from "../src/lib/self.ts";
import { type Call, decide, normalizeAll } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { answer, argvOf, asShell, callTool, tooled, toolName } from "../src/tools/cli.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** A role that may only search the web: no shell, so no `radar` commands. */
const webOnly = () => {
  mkdirSync(w.home.roles, { recursive: true });
  writeFileSync(join(w.home.roles, "web-only.md"), "---\ndescription: Looks things up.\ntools: [web]\n---\nLook it up.\n");
  return loadRole(w.home, "web-only");
};

const tool = (name: string) => {
  const c = tooled().find((x) => toolName(x) === name);
  assert.ok(c, `no tool ${name}`);
  return c;
};

test("the commands agents run most are tools, each with a doc and an object schema", () => {
  const names = tooled().map(toolName);
  for (const n of ["done", "note", "search", "new", "ask", "finding", "pr_show"]) assert.ok(names.includes(n), n);
  for (const c of tooled()) {
    assert.ok(c.tool.doc.length > 10, `${c.name}: a doc the model reads`);
    assert.equal(c.tool.params.type, "object", c.name);
    for (const k of c.tool.pos ?? []) assert.ok(k in c.tool.params.properties, `${c.name}: its word ${k} is a parameter`);
  }
});

test("a call's arguments make the command line: flags as --name=value, repeated for a list, then its words after --", () => {
  assert.deepEqual(argvOf(tool("note"), { id: "rd-aaaaaa", text: "--force was the wrong call" }), [
    "note",
    "--",
    "rd-aaaaaa",
    "--force was the wrong call",
  ]);
  assert.deepEqual(argvOf(tool("new"), { title: "Fix it", blocked_by: ["rd-1", "rd-2"], backlog: true, why: "waits on rd-1" }), [
    "new",
    "--blocked-by=rd-1",
    "--blocked-by=rd-2",
    "--backlog",
    "--why=waits on rd-1",
    "--",
    "Fix it",
  ]);
  assert.deepEqual(argvOf(tool("pr_show"), {}), ["pr", "show"]);
});

test("a tool call is judged as the command it runs, for every role", () => {
  const viaTool = (name: string, input: Record<string, unknown>) =>
    normalizeAll("claude", { tool_name: `mcp__radar__${name}`, tool_input: input, cwd: w.clone });
  const [call] = viaTool("finding", { id: "f-1", outcome: "fixed", why: "guarded the null" });
  assert.equal(call?.tool, "bash");
  assert.equal(call?.input.command, "radar finding --why='guarded the null' -- f-1 fixed", "command words bare, text quoted");
  for (const role of ["coder", "verifier", "lead"]) {
    const r = loadRole(w.home, role);
    const shell: Call = { tool: "bash", name: "Bash", input: { command: String(call?.input.command) }, cwd: w.clone };
    assert.deepEqual(decide(call as Call, r, w.home), decide(shell, r, w.home), role);
  }
  assert.equal(decide(call as Call, webOnly(), w.home).allow, false, "a role that can't run commands can't call them as tools");
  assert.equal(asShell({ tool: "other", name: "mcp__linear__create_issue", input: {}, cwd: w.clone }), null, "another server's tools");
});

test("a role that may run commands gets the radar server with its run's role, ticket and home; one that can't, none", () => {
  const coder = mcpFor({ db: w.db, cfg: w.cfg, home: w.home, ticket: "rd-aaaaaa", epoch: 3 }, "coder").radar;
  assert.ok(coder && "command" in coder);
  assert.deepEqual(coder.command.slice(-2), ["tools", "serve"]);
  assert.deepEqual(coder.env, { RADAR_HOME: w.home.root, RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_EPOCH: "3" });
  assert.equal(mcpFor({ db: w.db, cfg: w.cfg, home: w.home }, "verifier").radar, undefined);
});

test("a call whose arguments don't fit is refused before anything runs, saying what's wrong", async () => {
  const saved = process.env.RADAR_HOME;
  process.env.RADAR_HOME = w.home.root;
  try {
    const ran: string[][] = [];
    const run = async (argv: string[]) => {
      ran.push(argv);
      return { code: 0, out: "ok" };
    };
    const bad = await callTool("finding", { id: "f-1", outcome: "maybe", why: "" }, { RADAR_ROLE: "coder" }, run);
    assert.equal(bad.isError, true);
    assert.match(bad.content[0]?.text ?? "", /don't fit: \/outcome/);
    webOnly();
    const refused = await callTool("note", { id: "rd-x", text: "hi" }, { RADAR_ROLE: "web-only" }, run);
    assert.match(refused.content[0]?.text ?? "", /^refused: /, "the server checks the policy itself, whatever the harness's hook saw");
    assert.equal(ran.length, 0);
    const ok = await callTool("note", { id: "rd-x", text: "hi" }, { RADAR_ROLE: "coder" }, run);
    assert.deepEqual([ok.isError, ran], [undefined, [["note", "--", "rd-x", "hi"]]]);
  } finally {
    process.env.RADAR_HOME = saved;
  }
});

test("the server speaks MCP: it lists the tools with their schemas and answers what it doesn't know", async () => {
  const init = (await answer({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as {
    result: { serverInfo: { name: string }; capabilities: object };
  };
  assert.equal(init.result.serverInfo.name, "radar");
  assert.equal(await answer({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list = (await answer({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as {
    result: { tools: { name: string; inputSchema: { type: string; required?: string[] } }[] };
  };
  const done = list.result.tools.find((t) => t.name === "done");
  assert.deepEqual(done?.inputSchema.required, ["id"]);
  assert.ok(await answer({ jsonrpc: "2.0", id: 3, method: "resources/list" }).then((r) => "error" in (r as object)));
});

test("end to end: a worker's note through `radar tools serve` lands on its ticket", async () => {
  const t = createTicket(w.db, "human:me", { title: "Fix the parser" });
  const child = spawn(process.execPath, ["--import", "./test/setup.ts", BIN, "tools", "serve"], {
    env: { ...process.env, RADAR_HOME: w.home.root, RADAR_ROLE: "coder" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines: string[] = [];
  let buf = "";
  child.stdout.on("data", (d: Buffer) => {
    buf += d.toString();
    const parts = buf.split("\n");
    buf = parts.pop() ?? "";
    lines.push(...parts.filter(Boolean));
  });
  const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "note", arguments: { id: t.id, text: "--tried the lenient parser first" } },
  });
  for (let i = 0; i < 300 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  child.stdin.end();
  await new Promise((r) => child.on("close", r));
  const reply = JSON.parse(lines.find((l) => l.includes('"id":2')) ?? "{}") as {
    result?: { content: { text: string }[]; isError?: boolean };
  };
  assert.equal(reply.result?.isError, undefined, reply.result?.content[0]?.text);
  assert.match(reply.result?.content[0]?.text ?? "", new RegExp(`noted on ${t.id}`));
  assert.ok(getTicket(w.db, t.id));
});
