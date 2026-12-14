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
//
// Started before Radar is signed in (`radar mcp login` after the agent's session began), the proxy answers the agent
// itself: no tools, and instructions naming the command. It watches for the sign-in, then initializes the hosted server
// with the agent's own initialize and tells the agent its tools changed (`notifications/tools/list_changed`), so they
// appear in the running session without a restart.

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type ProxyOptions = {
  url: string;
  /** The headers that sign each request in; asked again after a 401. Throws while there's no sign-in. */
  header: (retry: boolean) => Promise<Record<string, string>> | Record<string, string>;
  /** Whether a sign-in may be there now: cheap, asked every `pollMs` while the proxy waits for one. Absent: always. */
  signedIn?: () => boolean;
  /** The server's name, as the agent sees it while it waits for a sign-in. */
  name?: string;
  pollMs?: number;
  input: Readable;
  output: Writable;
  fetch?: typeof fetch;
  /** Where a failure is told (never the credential). */
  warn?: (msg: string) => void;
};

type Message = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: { protocolVersion?: string } & Record<string, unknown>;
};
type Reply = { id?: string | number | null; result?: { protocolVersion?: string } };

/** What the proxy answers, waiting for a sign-in, to a request it can answer without the server. */
const EMPTY: Record<string, unknown> = {
  "tools/list": { tools: [] },
  "resources/list": { resources: [] },
  "prompts/list": { prompts: [] },
  ping: {},
};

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
  let header: Record<string, string> = {};
  /** Why there's no sign-in yet, while the proxy answers the agent itself; null once it relays. */
  let waiting: string | null = null;
  let watch: ReturnType<typeof setInterval> | undefined;
  const write = (m: unknown) => o.output.write(`${JSON.stringify(m)}\n`);
  const fail = (m: Message, why: string) => {
    o.warn?.(why);
    if (m.id !== undefined && m.id !== null) write({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: why } });
  };
  const signIn = async (retry: boolean): Promise<string | null> => {
    try {
      header = await o.header(retry);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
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

  /** Sends `m` to the server and returns its replies (none for a notification). */
  async function send(m: Message): Promise<unknown[] | string> {
    let r = await post(m);
    if (r.status === 401) {
      const why = await signIn(true);
      if (why) return why;
      r = await post(m);
    }
    if (r.status === 202) return [];
    const sid = r.headers.get("mcp-session-id");
    if (sid) session = sid;
    if (!r.ok) return `${o.url} answered ${r.status}${r.status === 401 ? ": the sign-in was refused" : ""}`;
    const type = r.headers.get("content-type") ?? "";
    const text = await r.text();
    const replies = type.includes("text/event-stream") ? sseMessages(text) : text.trim() ? [JSON.parse(text) as unknown] : [];
    if (m.method === "initialize") for (const reply of replies.flat()) version = (reply as Reply).result?.protocolVersion ?? version;
    return replies.flat();
  }

  async function relay(m: Message): Promise<void> {
    const got = await send(m);
    if (typeof got === "string") return fail(m, got);
    for (const reply of got) write(reply);
  }

  /** Answers a message while there's no sign-in: what needs no server, empty; anything else, the command to run. */
  function answer(m: Message): void {
    if (m.id === undefined || m.id === null) return;
    const empty = m.method ? EMPTY[m.method] : undefined;
    if (empty) write({ jsonrpc: "2.0", id: m.id, result: empty });
    else write({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: waiting } });
  }

  /** The sign-in arrived: initialize the server as the agent asked, and tell the agent its tools changed. */
  async function connect(init: Message): Promise<void> {
    if (await signIn(false)) return;
    const got = await send({ ...init, id: "radar-proxy-initialize" });
    if (typeof got === "string") return void o.warn?.(got);
    await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    waiting = null;
    clearInterval(watch);
    write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  }

  async function initialize(m: Message): Promise<void> {
    const why = await signIn(false);
    if (!why) return relay(m);
    waiting = `${o.name ?? o.url} isn't signed in yet (${why}); its tools appear here once it is`;
    write({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: o.name ?? "radar-mcp-proxy", version: "0" },
        instructions: waiting,
      },
    });
    let busy = false;
    watch = setInterval(() => {
      if (busy || !(o.signedIn?.() ?? true)) return;
      busy = true;
      connect(m)
        .catch((e: Error) => o.warn?.(`${o.url}: ${e.message}`))
        .finally(() => {
          busy = false;
        });
    }, o.pollMs ?? 3000);
  }

  const pending: Promise<void>[] = [];
  let ready: Promise<void> = Promise.resolve();
  try {
    for await (const line of createInterface({ input: o.input, crlfDelay: Number.POSITIVE_INFINITY })) {
      if (!line.trim()) continue;
      let m: Message;
      try {
        m = JSON.parse(line) as Message;
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } });
        continue;
      }
      const go = async () => {
        if (waiting !== null) return answer(m);
        await relay(m).catch((e: unknown) => fail(m, `${o.url}: ${(e as Error).message}`));
      };
      // initialize goes first and alone: what it returns (the session, the version) every later request carries.
      if (m.method === "initialize") {
        ready = initialize(m).catch((e: unknown) => fail(m, `${o.url}: ${(e as Error).message}`));
        pending.push(ready);
      } else pending.push(ready.then(go));
    }
    await Promise.all(pending);
  } finally {
    clearInterval(watch);
  }
}
