// pi's MCP servers from Radar (defaults/harness/pi/radar-mcp.ts, and the pi adapter's part in src/harness/pi/index.ts): the
// adapter loads the extension only when a run has servers, a hosted one through Radar's proxy and an OAuth one left
// out; the extension starts each server over stdio, registers its tools as mcp__<server>__<tool> (switched on by --tools),
// relays a call and its result, turns an error result into a failed call, and leaves out a server that won't start.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import extension, { toPi } from "../defaults/harness/pi/radar-mcp.ts";
import type { Tool } from "../src/harness/harness.ts";
import { PI_MCP, PiHarness, piServers } from "../src/harness/pi/index.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

/** A stdio MCP server with two tools: `echo` answers with its text, `boom` with an error result. */
const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
console.log("starting up (a log line, not a message)");
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake" } } });
  else if (m.method === "tools/list" && !m.params.cursor) send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "Says it back", inputSchema: { type: "object", properties: { text: { type: "string" } } } }], nextCursor: "2" } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "boom" }] } });
  else if (m.method === "tools/call" && m.params.name === "echo") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "you said " + m.params.arguments.text }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { isError: true, content: [{ type: "text", text: "it broke" }] } });
});`;

type Registered = { name: string; description: string; parameters: unknown; execute: (id: string, p: unknown) => Promise<unknown> };

function fakePi(flags: Record<string, string>) {
  const handlers = new Map<string, (e?: unknown) => Promise<unknown>>();
  const tools: Registered[] = [];
  return {
    tools,
    fire: (ev: string) => handlers.get(ev)?.() ?? Promise.resolve(),
    api: {
      registerFlag: () => {},
      getFlag: (n: string) => flags[n],
      on: (ev: string, h: (e?: unknown) => Promise<unknown>) => handlers.set(ev, h),
      registerTool: (t: Registered) => tools.push(t),
    },
  };
}

test("pi mcp: the adapter loads Radar's extension with the servers, hosted ones through the proxy, OAuth ones left out", () => {
  const mcp = {
    wiki: { url: "https://wiki.example.com/mcp", auth: "header" as const },
    docs: { url: "https://docs.example.com/mcp", auth: "none" as const },
    notion: { url: "https://mcp.notion.com/mcp", auth: "oauth" as const },
    files: { command: ["files-mcp", "--stdio"], secret: false },
  };
  const s = piServers(mcp);
  assert.deepEqual(Object.keys(s).sort(), ["docs", "files", "wiki"]);
  assert.deepEqual(s.wiki?.args.slice(-2), ["mcp-proxy", "wiki"]);
  assert.deepEqual(s.files, { command: "files-mcp", args: ["--stdio"] });
  assert.deepEqual(
    piServers({ radar: { command: ["node", "radar.js", "tools", "serve"], secret: false, env: { RADAR_ROLE: "coder" } } }).radar,
    { command: "node", args: ["radar.js", "tools", "serve"], env: { RADAR_ROLE: "coder" } },
    "a server's variables (Radar's own tools server: its role and ticket) reach pi",
  );

  const h = new PiHarness(DEFAULT_CONFIG);
  const spec = {
    role: "lead",
    system: "s",
    prompt: "",
    cwd: w.dir,
    tools: ["read"] as Tool[],
    tier: "frontier" as const,
    scratchDir: w.dir,
  };
  const argv = h.interactiveCommand({ ...spec, mcp });
  assert.ok(argv.includes("--no-mcp"), "your own pi MCP servers stay out");
  const at = argv.indexOf(PI_MCP);
  assert.ok(at > 0 && argv[at - 1] === "--extension" && argv[at + 1] === "--radar-mcp");
  assert.deepEqual(JSON.parse(readFileSync(argv[at + 2] as string, "utf8")), s);
  assert.equal(argv[argv.indexOf("--tools") + 1], "read,ls,mcp__wiki__*,mcp__docs__*,mcp__files__*", "pi switches on what --tools names");
  assert.doesNotMatch(readFileSync(argv[at + 2] as string, "utf8"), /secret|token|Bearer/i);
  assert.ok(!h.interactiveCommand(spec).includes(PI_MCP), "no servers: no extension");
  assert.ok(!h.interactiveCommand({ ...spec, mcp: { notion: mcp.notion } }).includes(PI_MCP), "only an OAuth one: none");
});

test("pi mcp: the extension registers each server's tools by Radar's names, relays calls, and skips a server that won't start", async () => {
  const script = join(w.dir, "server.cjs");
  writeFileSync(script, SERVER);
  const list = join(w.dir, "servers.json");
  writeFileSync(
    list,
    JSON.stringify({ fake: { command: process.execPath, args: [script] }, broken: { command: join(w.dir, "nothing-here") } }),
  );
  const pi = fakePi({});
  const warned: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((s: string) => {
    warned.push(String(s));
    return true;
  }) as typeof process.stderr.write;
  try {
    await extension(pi.api, ["node", "pi", "--radar-mcp", list]);
  } finally {
    process.stderr.write = write;
  }
  try {
    assert.deepEqual(
      pi.tools.map((t) => t.name),
      ["mcp__fake__echo", "mcp__fake__boom"],
      "every page of tools/list",
    );
    assert.deepEqual(pi.tools[0]?.parameters, { type: "object", properties: { text: { type: "string" } } });
    assert.equal(pi.tools[0]?.description, "Says it back");
    assert.deepEqual(await pi.tools[0]?.execute("1", { text: "hi" }), { content: [{ type: "text", text: "you said hi" }], details: {} });
    await assert.rejects(pi.tools[1]?.execute("2", {}) as Promise<unknown>, /it broke/);
    assert.ok(warned.some((x) => /broken's tools aren't available/.test(x)));
  } finally {
    await pi.fire("session_shutdown");
  }
});

test("pi mcp: a result's images stay images; other content is its text", () => {
  assert.deepEqual(
    toPi({
      content: [
        { type: "image", data: "aGk=", mimeType: "image/jpeg" },
        { type: "resource", resource: { uri: "x", text: "doc" } },
      ],
    }).content,
    [
      { type: "image", data: "aGk=", mimeType: "image/jpeg" },
      { type: "text", text: "doc" },
    ],
  );
  assert.deepEqual(toPi({ structuredContent: { n: 1 } }).content, [{ type: "text", text: '{"n":1}' }]);
});
