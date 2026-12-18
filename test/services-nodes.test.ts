// MCP tool nodes (src/services/nodes.ts): each tool of a connected MCP server Radar has listed is a workflow node type,
// `mcp/<server>/<tool>@1`, its params checked against the tool's schema on save and the whole schema when it starts. A
// node calls the tool as `radar mcp call` does, detached, as the run's author: who may use the server, and which tools
// change things, decided as for that author's own call.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { advanceAll, startRun } from "../src/flows/run.ts";
import { saveWorkflow } from "../src/flows/store.ts";
import { loadConfig, patchConfig } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { loadModules } from "../src/lib/modules.ts";
import { envAs } from "../src/lib/self.ts";
import { type Doc, FORMAT } from "../src/lib/workflow-doc.ts";
import { check, errorsOf } from "../src/nodes/check.ts";
import { nodeType, readNodeSources } from "../src/nodes/types.ts";
import { mcpTools } from "../src/services/mcp-client.ts";
import { mcpNodeTypes, partOf } from "../src/services/nodes.ts";
import type { ServiceCtx } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

loadModules(MODULES);
const ME = "human:sam";
let w: World;
let server: Server;
let called: { name?: string; args?: unknown }[];
const home = process.env.RADAR_HOME;

const TOOLS = [
  {
    name: "get_pages",
    description: "Pages in a space\nwith more on the next line",
    inputSchema: { type: "object", properties: { space: { type: "string" }, limit: { type: "integer", minimum: 1 } }, required: ["space"] },
    outputSchema: { type: "object", properties: { count: { type: "integer" }, titles: { type: "array", items: { type: "string" } } } },
  },
  { name: "createPage", description: "Makes one", inputSchema: { type: "object", properties: { title: { type: "string" } } } },
];

beforeEach(async () => {
  w = world();
  // The node's `radar mcp call` runs as a child process: it must open this test's home, never the person's.
  process.env.RADAR_HOME = w.home.root;
  called = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
      if (m.id === undefined) return res.writeHead(202).end();
      if (m.method === "tools/call") called.push({ name: m.params?.name, args: m.params?.arguments });
      const args = m.params?.arguments as { space?: string } | undefined;
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "wiki" } }
          : m.method === "tools/list"
            ? { tools: TOOLS }
            : { structuredContent: { count: 2, titles: [`${args?.space}: one`, `${args?.space}: two`] }, content: [] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  patchConfig(w.home, { mcpServers: [{ name: "wiki", url: `http://127.0.0.1:${port}/mcp`, roles: ["lead"] }] });
});
afterEach(async () => {
  if (home === undefined) delete process.env.RADAR_HOME;
  else process.env.RADAR_HOME = home;
  await new Promise((r) => server.close(r));
  w.cleanup();
});

const ctx = (): ServiceCtx => ({ db: w.db, home: w.home, cfg: loadConfig(w.home), log: consoleLogger("t", "off"), actor: ME });
const doc = (nodes: Doc["nodes"], ends: Doc["ends"], extra: Partial<Doc> = {}): Doc => ({
  radar: FORMAT,
  title: "Wiki",
  nodes: { start: { type: "core/start@1" }, ...nodes },
  ends,
  ...extra,
});

test("a listed server's tools become node types: ids, effects, params from the input schema, outputs from the output schema", async () => {
  assert.deepEqual(mcpNodeTypes(w.home), [], "nothing listed yet");
  await mcpTools(ctx(), "wiki");
  const types = mcpNodeTypes(w.home);
  assert.deepEqual(
    types.map((t) => [t.id, t.effects]),
    [
      ["mcp/wiki/get-pages", ["reads"]],
      ["mcp/wiki/create-page", ["external"]],
    ],
  );
  const get = types[0];
  assert.match(get?.summary ?? "", /^Pages in a space \(an MCP tool, called as the run's author; it only reads\)/);
  assert.deepEqual(
    (Array.isArray(get?.outputs) ? get.outputs : []).map((o) => [o.name, o.type]),
    [
      ["result", "json"],
      ["text", "text"],
      ["count", "number"],
      ["titles", "list<text>"],
    ],
  );
  assert.equal(partOf("listIssues_v2"), "list-issues-v2");
  assert.equal(partOf("Ünïcode"), null, "a name that can't be an id offers no node");

  // A server no longer set up offers nothing, whatever list was kept.
  patchConfig(w.home, { mcpServers: [] });
  assert.deepEqual(mcpNodeTypes(w.home), []);
});

test("a node calls its tool as the run's author: arguments checked on save and at the start, outputs handed on", async () => {
  await mcpTools(ctx(), "wiki");
  readNodeSources(w.home, { fresh: true });
  assert.ok(nodeType("mcp/wiki/get-pages@1"));
  const bad = doc(
    { pages: { type: "mcp/wiki/get-pages@1", params: { space: 3, limit: 0 }, after: ["start.fired"] } },
    { done: ["pages.done"], failed: ["pages.failed"] },
  );
  assert.deepEqual(
    errorsOf(check(bad, { db: w.db, home: w.home, name: "t" })).map((p) => p.path),
    ["nodes.pages.params.space", "nodes.pages.params.limit"],
  );

  // The space comes from the run's input: not required on save, checked whole when it starts.
  const d = doc(
    {
      pages: {
        type: "mcp/wiki/get-pages@1",
        params: { limit: 5 },
        inputs: { space: { from: "input.space" } },
        after: ["start.fired"],
      },
      say: { type: "core/text@1", params: { template: "{pages.count} pages: {pages.titles}" }, after: ["pages.done"] },
    },
    { done: ["say.done"], failed: ["pages.failed"] },
    { inputs: { space: { type: "text" } } },
  );
  assert.deepEqual(errorsOf(check(d, { db: w.db, home: w.home, name: "wiki" })), []);
  saveWorkflow(w.db, w.home, ME, "wiki", d, { why: "for the test" });
  const c = { db: w.db, home: w.home };
  const r = startRun(c, ME, "wiki", { title: "pages", input: { space: "eng" } });
  for (let i = 0; i < 100 && runs.get(w.db, r.id)?.status === "running"; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    advanceAll(c);
  }
  const rows = execs.ofRun(w.db, r.id);
  assert.equal(runs.get(w.db, r.id)?.ended_by, "done", rows.find((e) => e.node === "pages")?.error ?? "");
  assert.deepEqual(called, [{ name: "get_pages", args: { limit: 5, space: "eng" } }]);
  assert.equal(rows.find((e) => e.node === "say")?.outputs.text, "2 pages: eng: one, eng: two");
});

test("a node runs as its author: the person as the person, the lead's session as the lead, a worker never", () => {
  assert.equal(envAs(ME, {}).RADAR_ROLE, undefined);
  assert.equal(envAs("human:sam via ui", {}).RADAR_ROLE, undefined, "the web UI is the person");
  assert.equal(envAs("human:sam via lead", { RADAR_TICKET: "rd-1", RADAR_EPOCH: "2" }).RADAR_ROLE, "lead");
  assert.equal(envAs("agent:lead", { RADAR_TICKET: "rd-1" }).RADAR_TICKET, undefined, "a run's own markers never pass on");
  assert.throws(() => envAs("agent:worker-rd-1", {}), /can't run Radar's commands as their author/);
});
