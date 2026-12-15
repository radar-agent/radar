// Services from scripts: `radar mcp tools|call` signed in as Radar (src/services/mcp-client.ts), a read action's data
// for --json, and who may use what: the person anything, an agent what its role is given, a plugin's command only the
// services its manifest names (src/services/script-use.ts).
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { loadConfig, patchConfig } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { runAction } from "../src/services/actions.ts";
import { resultData } from "../src/services/cli/mcp/call.ts";
import { serviceByMcp } from "../src/services/index.ts";
import { mcpCall, mcpTools } from "../src/services/mcp-client.ts";
import { mcpAccess, pluginRefused } from "../src/services/script-use.ts";
import type { Service, ServiceCtx } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let server: Server;
let calls: { method: string; args?: unknown; session?: string }[];
beforeEach(async () => {
  w = world();
  calls = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
      calls.push({ method: m.method, args: m.params?.arguments, session: String(req.headers["mcp-session-id"] ?? "") });
      if (m.id === undefined) return res.writeHead(202).end();
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "wiki" } }
          : m.method === "tools/list"
            ? {
                tools: [
                  { name: "get_pages", description: "Pages" },
                  { name: "create_page", description: "Makes one" },
                ],
              }
            : { content: [{ type: "text", text: JSON.stringify({ got: m.params?.name, args: m.params?.arguments }) }] };
      // Answered as an event stream, as many hosted servers do.
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s-1" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  patchConfig(w.home, { mcpServers: [{ name: "wiki", url: `http://127.0.0.1:${port}/mcp`, roles: ["lead"] }] });
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  w.cleanup();
});

const ctx = (role: string | null = null): ServiceCtx => ({
  db: w.db,
  home: w.home,
  cfg: loadConfig(w.home),
  log: consoleLogger("t", "off"),
  actor: role ? `agent:${role}` : "human:me",
  role,
});

test("a script lists a connected server's tools and calls one, in a session, as Radar signs in", async () => {
  const tools = await mcpTools(ctx(), "wiki");
  assert.deepEqual(
    tools.map((t) => [t.name, t.reads]),
    [
      ["get_pages", true],
      ["create_page", false],
    ],
  );
  const r = await mcpCall(ctx(), "wiki", "get_pages", { space: "eng" }, false);
  assert.deepEqual(resultData(r), { got: "get_pages", args: { space: "eng" } });
  assert.deepEqual(
    calls.map((x) => x.method),
    ["initialize", "notifications/initialized", "tools/list", "initialize", "notifications/initialized", "tools/call"],
  );
  assert.equal(calls.at(-1)?.session, "s-1", "the session the server gave is sent back");
  await assert.rejects(mcpCall(ctx(), "wiki", "create_page", {}, false), /changes things, and this may only read/);
});

test("who may: the person anything; the lead a server it's given; another role nothing; a plugin what the person approved", () => {
  const s = serviceByMcp("wiki", loadConfig(w.home)) as Service;
  assert.equal(mcpAccess(ctx(), s), "write");
  assert.equal(mcpAccess(ctx("lead"), s), "write");
  assert.equal(mcpAccess(ctx("coder"), s), null);

  assert.equal(pluginRefused(s, "read", {}), null, "not a plugin's command");
  assert.match(
    pluginRefused(s, "read", { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: "" }) ?? "",
    /hasn't been given wiki.*radar plugin approve report/,
  );
  const reads = { RADAR_PLUGIN: "report", RADAR_PLUGIN_SERVICES: "intercom:read,wiki:read" };
  assert.equal(pluginRefused(s, "read", reads), null);
  assert.match(pluginRefused(s, "write", reads) ?? "", /may only read wiki/);
  assert.equal(pluginRefused(s, "write", { ...reads, RADAR_PLUGIN_SERVICES: "wiki:write" }), null);
});

test("a read action's data is what --json prints; one with text only says so", async () => {
  const fake: Service = {
    id: "fake",
    name: "Fake",
    doc: "",
    secrets: [],
    connect: "",
    check: async () => ({ ok: true }),
    sources: [],
    actions: [
      { verb: "rows", access: "read", help: "", run: async () => ({ text: "2 rows", data: [{ a: 1 }, { a: 2 }] }) },
      { verb: "words", access: "read", help: "", run: async () => "just words" },
    ],
  };
  const args = (json: boolean) => ({ pos: [], flags: new Map(json ? [["json", ["true"]]] : []) });
  assert.equal(await runAction(ctx(), fake, "rows", args(false)), "2 rows");
  assert.deepEqual(JSON.parse(await runAction(ctx(), fake, "rows", args(true))), [{ a: 1 }, { a: 2 }]);
  await assert.rejects(runAction(ctx(), fake, "words", args(true)), /has no --json yet/);
});
