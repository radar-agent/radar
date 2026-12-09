// The MCP proxy: a stdio MCP server that relays each message to a hosted one over MCP's streamable HTTP, adding the
// server's sign-in on every request. An agent sees a local server under the service's name, so tool names and the
// hook's checks don't change, and the credential never reaches its config, arguments or environment. Every harness can
// start a stdio server, so one proxy gives every harness the same hosted servers (docs/plans/services.md, section 9).
//
// Per the transport: each message is a POST of one JSON-RPC message; the reply is JSON, or an SSE stream whose events
// carry messages; a notification or response is answered 202 with no body. The session id the server gives on
// initialize (`Mcp-Session-Id`) and the protocol version it agreed are sent on every later request. A 401 asks for the
// header again (a sign-in may have been refreshed) and retries once. Messages the server would start itself (a GET
// stream) aren't relayed: tools, resources and prompts don't need them.

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type ProxyOptions = {
  url: string;
  /** The headers that sign each request in; asked again after a 401. */
  header: (retry: boolean) => Promise<Record<string, string>> | Record<string, string>;
  input: Readable;
  output: Writable;
  fetch?: typeof fetch;
  /** Where a failure is told (never the credential). */
  warn?: (msg: string) => void;
};

type Message = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: { protocolVersion?: string } };
type Reply = { result?: { protocolVersion?: string } };

/** The JSON-RPC messages in an SSE body: each event's data lines, joined. */
export function sseMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data.trim()) continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      // not a message: a keep-alive or a comment
    }
  }
  return out;
}

/** Relays stdin to the hosted server until stdin ends. Resolves once every reply is written. */
export async function runProxy(o: ProxyOptions): Promise<void> {
  const http = o.fetch ?? fetch;
  let session: string | null = null;
  let version: string | null = null;
  let header = await o.header(false);
  const write = (m: unknown) => o.output.write(`${JSON.stringify(m)}\n`);
  const fail = (m: Message, why: string) => {
    o.warn?.(why);
    if (m.id !== undefined && m.id !== null) write({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: why } });
  };

  const post = (m: Message) =>
    http(o.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
        ...(version ? { "mcp-protocol-version": version } : {}),
        ...header,
      },
      body: JSON.stringify(m),
    });

  async function relay(m: Message): Promise<void> {
    let r = await post(m);
    if (r.status === 401) {
      header = await o.header(true);
      r = await post(m);
    }
    if (r.status === 202) return;
    const sid = r.headers.get("mcp-session-id");
    if (sid) session = sid;
    if (!r.ok) return fail(m, `${o.url} answered ${r.status}${r.status === 401 ? ": the sign-in was refused" : ""}`);
    const type = r.headers.get("content-type") ?? "";
    const text = await r.text();
    const replies = type.includes("text/event-stream") ? sseMessages(text) : text.trim() ? [JSON.parse(text) as unknown] : [];
    for (const reply of replies.flat()) {
      if (m.method === "initialize") version = (reply as Reply).result?.protocolVersion ?? version;
      write(reply);
    }
  }

  const pending: Promise<void>[] = [];
  let ready: Promise<void> = Promise.resolve();
  for await (const line of createInterface({ input: o.input, crlfDelay: Number.POSITIVE_INFINITY })) {
    if (!line.trim()) continue;
    let m: Message;
    try {
      m = JSON.parse(line) as Message;
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } });
      continue;
    }
    const go = () => relay(m).catch((e: unknown) => fail(m, `${o.url}: ${(e as Error).message}`));
    // initialize goes first and alone: what it returns (the session, the version) every later request carries.
    if (m.method === "initialize") {
      ready = go();
      pending.push(ready);
    } else pending.push(ready.then(go));
  }
  await Promise.all(pending);
}
