// The MCP proxy (src/services/mcp-proxy.ts) against a fake hosted server: each stdio message becomes a POST with the
// sign-in added; JSON and SSE replies come back as lines; the session id and protocol version from initialize go on
// every later request; a notification is relayed without a reply; a 401 asks for the header again and retries once;
// and an agent can't run the proxy itself.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { runProxy, sseMessages } from "../src/services/mcp-proxy.ts";
import { type World, world } from "./helpers.ts";

type Seen = { method: string; auth: string | undefined; session: string | undefined; version: string | undefined };

async function fakeServer(o: { refuseFirst?: boolean } = {}) {
  const seen: Seen[] = [];
  let refused = false;
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let s = "";
      req.on("data", (c) => {
        s += c;
      });
      req.on("end", () => done(s));
    });
  const server = createServer(async (req, res) => {
    const m = JSON.parse(await body(req)) as { id?: number; method: string };
    const auth = req.headers.authorization;
    seen.push({
      method: m.method,
      auth,
      session: req.headers["mcp-session-id"] as string | undefined,
      version: req.headers["mcp-protocol-version"] as string | undefined,
    });
    if (auth !== "Bearer good" || (o.refuseFirst && !refused && m.method === "tools/call")) {
      refused = true;
      res.writeHead(401).end();
      return;
    }
    if (m.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (m.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", serverInfo: { name: "fake" } } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "search" }] } })}\n\n: keep-alive\n\n`,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen, close: () => server.close() };
}

/** Runs the proxy over these lines and returns what it wrote, one message a line. */
async function relay(url: string, lines: unknown[], header: (retry: boolean) => Record<string, string>) {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (c) => {
    written += c;
  });
  const done = runProxy({ url, header, input, output });
  for (const l of lines) input.write(`${JSON.stringify(l)}\n`);
  input.end();
  await done;
  return written
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { id?: number; result?: unknown; error?: { message: string } });
}

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } };
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
const call = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search" } };

test("mcp proxy: initialize, a notification and a request, with the sign-in, session and version on each", async () => {
  const s = await fakeServer();
  try {
    const out = await relay(s.url, [init, initialized, list], () => ({ Authorization: "Bearer good" }));
    assert.deepEqual(
      out.map((m) => m.id),
      [1, 2],
      "a reply for each request, none for the notification",
    );
    assert.deepEqual(out[1]?.result, { tools: [{ name: "search" }] }, "an SSE reply, unwrapped");
    assert.deepEqual(
      s.seen.map((x) => [x.method, x.auth, x.session ?? null, x.version ?? null]),
      [
        ["initialize", "Bearer good", null, null],
        ["notifications/initialized", "Bearer good", "sess-1", "2025-06-18"],
        ["tools/list", "Bearer good", "sess-1", "2025-06-18"],
      ],
    );
  } finally {
    s.close();
  }
});

test("mcp proxy: a 401 asks for the header again and retries once; a refusal after that is an error reply", async () => {
  const s = await fakeServer({ refuseFirst: true });
  try {
    let asked = 0;
    const out = await relay(s.url, [init, call], () => {
      asked++;
      return { Authorization: "Bearer good" };
    });
    assert.equal(asked, 2, "once to start, once after the 401");
    assert.deepEqual(
      out.map((m) => m.id),
      [1, 3],
    );
    const bad = await relay(s.url, [init], () => ({ Authorization: "Bearer stale" }));
    assert.match(bad[0]?.error?.message ?? "", /401: the sign-in was refused/);
  } finally {
    s.close();
  }
});

test("mcp proxy: started before Radar is signed in, it answers with no tools, then announces them once the sign-in lands", async () => {
  const s = await fakeServer();
  const input = new PassThrough();
  const output = new PassThrough();
  type Out = {
    id?: number | string;
    method?: string;
    result?: { capabilities?: unknown; instructions?: string; tools?: unknown[] };
    error?: { message: string };
  };
  const got: Out[] = [];
  let buffered = "";
  output.on("data", (c) => {
    buffered += c;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const l of lines) if (l.trim()) got.push(JSON.parse(l));
  });
  let signedIn = false;
  const header = () => {
    if (!signedIn) throw new Error("Radar isn't signed in to wiki: radar mcp login wiki");
    return { Authorization: "Bearer good" };
  };
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(f(), "timed out waiting");
  };
  try {
    const done = runProxy({ url: s.url, header, signedIn: () => signedIn, name: "wiki", pollMs: 20, input, output });
    for (const l of [init, initialized, list, call]) input.write(`${JSON.stringify(l)}\n`);
    await until(() => got.length >= 3);
    assert.deepEqual(got[0]?.result?.capabilities, { tools: { listChanged: true } }, "it says its tools may change");
    assert.match(got[0]?.result?.instructions ?? "", /isn't signed in yet.*radar mcp login wiki/);
    assert.deepEqual(got[1]?.result, { tools: [] }, "no tools yet");
    assert.match(got[2]?.error?.message ?? "", /radar mcp login wiki/, "a call says what to run");
    assert.equal(s.seen.length, 0, "nothing reaches the server without a sign-in");

    signedIn = true; // radar mcp login, in another process
    await until(() => got.some((m) => m.method === "notifications/tools/list_changed"));
    assert.deepEqual(
      s.seen.map((x) => [x.method, x.auth]),
      [
        ["initialize", "Bearer good"],
        ["notifications/initialized", "Bearer good"],
      ],
      "the server is initialized once, signed in",
    );
    input.write(`${JSON.stringify({ ...list, id: 4 })}\n`);
    await until(() => got.some((m) => m.id === 4));
    assert.deepEqual(got.find((m) => m.id === 4)?.result, { tools: [{ name: "search" }] }, "the tools, in the same session");
    assert.deepEqual(s.seen.at(-1)?.session, "sess-1");
    input.end();
    await done;
  } finally {
    s.close();
  }
});

test("mcp proxy: SSE events are read one message each, skipping comments", () => {
  assert.deepEqual(sseMessages('data: {"a":1}\n\n: ping\n\nevent: message\ndata: {"b":\ndata: 2}\n\n'), [{ a: 1 }, { b: 2 }]);
});

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

test("mcp proxy, login, logout: an agent can't run them, the lead included", () => {
  for (const role of ["lead", "coder"])
    for (const command of ["radar mcp-proxy linear", "radar mcp login wiki", "radar mcp logout wiki"]) {
      const d = decide({ tool: "bash", name: "Bash", input: { command }, cwd: w.home.root }, loadRole(w.home, role), w.home);
      assert.equal(d.allow, false, `${role}: ${command}`);
    }
});
