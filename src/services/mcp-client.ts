// Radar as an MCP client, for scripts (`radar mcp tools|call`): one of the person's connected MCP servers, signed in as
// an agent's would be (the header from the vault, Radar's OAuth sign-in, or a local server started with its secret),
// so a plugin's script reads Linear, Notion or any server the person connected without a key of its own. A hosted
// server is spoken to over streamable HTTP, a local one over stdio; each call opens, initializes, asks and closes.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isHosted } from "../harness/mcp.ts";
import type { Home } from "../lib/home.ts";
import { mcpDef, mcpRunEnv } from "./custom.ts";
import { serviceByMcp } from "./index.ts";
import { sseMessages } from "./mcp-proxy.ts";
import { isConnected, type ServiceCtx, ServiceError } from "./service.ts";

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean };
};
export type McpResult = { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };

type Rpc = { id?: number; result?: unknown; error?: { message?: string } };
type Transport = {
  request: (method: string, params?: unknown) => Promise<unknown>;
  notify: (method: string) => Promise<void>;
  close: () => void;
};

const INIT = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "radar", version: "1" } };
const TIMEOUT_MS = 120_000;

function hosted(url: string, header: (retry: boolean) => Promise<Record<string, string>>): Transport {
  let session: string | null = null;
  let version: string | null = null;
  let id = 0;
  let signed: Record<string, string> | null = null;
  const post = async (body: unknown, retry: boolean) => {
    signed = signed && !retry ? signed : await header(retry);
    return fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
        ...(version ? { "mcp-protocol-version": version } : {}),
        ...signed,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  };
  const send = async (body: { id?: number; method: string }) => {
    let r = await post(body, false);
    if (r.status === 401) r = await post(body, true);
    const sid = r.headers.get("mcp-session-id");
    if (sid) session = sid;
    if (r.status === 202) return [];
    if (!r.ok) throw new ServiceError(`${url} answered ${r.status}${r.status === 401 ? ": the sign-in was refused" : ""}`);
    const text = await r.text();
    return (r.headers.get("content-type") ?? "").includes("text/event-stream")
      ? (sseMessages(text) as Rpc[])
      : text.trim()
        ? [JSON.parse(text) as Rpc]
        : [];
  };
  return {
    async request(method, params) {
      const me = ++id;
      const reply = (await send({ jsonrpc: "2.0", id: me, method, params } as never)).find((m) => m.id === me);
      if (!reply) throw new ServiceError(`${url} didn't answer ${method}`);
      if (reply.error) throw new ServiceError(`${method}: ${reply.error.message ?? "failed"}`);
      if (method === "initialize") version = (reply.result as { protocolVersion?: string }).protocolVersion ?? null;
      return reply.result;
    },
    async notify(method) {
      await send({ jsonrpc: "2.0", method } as never);
    },
    close() {},
  };
}

function local(command: string[], env: Record<string, string>): Transport {
  const [cmd, ...args] = command;
  const child: ChildProcess = spawn(cmd as string, args, { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
  const waiting = new Map<number, (m: Rpc) => void>();
  let failed: Error | null = null;
  child.on("error", (e) => {
    failed = e;
    for (const w of waiting.values()) w({ error: { message: e.message } });
  });
  createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
    try {
      const m = JSON.parse(line) as Rpc;
      if (typeof m.id === "number") waiting.get(m.id)?.(m);
    } catch {}
  });
  let id = 0;
  return {
    request(method, params) {
      if (failed) return Promise.reject(new ServiceError(`${cmd}: ${(failed as Error).message}`));
      const me = ++id;
      return new Promise((done, fail) => {
        const timer = setTimeout(() => fail(new ServiceError(`${cmd} didn't answer ${method}`)), TIMEOUT_MS);
        waiting.set(me, (m) => {
          clearTimeout(timer);
          waiting.delete(me);
          if (m.error) fail(new ServiceError(`${method}: ${m.error.message ?? "failed"}`));
          else done(m.result);
        });
        child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: me, method, params })}\n`);
      });
    },
    async notify(method) {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
    },
    close() {
      child.stdin?.end();
      child.kill("SIGTERM");
    },
  };
}

/** A session with the connected MCP server `name`, initialized; `close` when done. */
export async function openMcp(c: ServiceCtx, name: string): Promise<{ t: Transport; reads: (tool: string) => boolean }> {
  const s = serviceByMcp(name, c.cfg);
  const spec = s?.mcp?.server(c.db);
  if (!s?.mcp || !spec) throw new ServiceError(`no MCP server ${name} (radar mcp list)`);
  if (!isConnected(c.db, s)) throw new ServiceError(`${s.name} isn't connected: ${s.connect}`);
  const reads = s.mcp.reads ?? (() => false);
  let t: Transport;
  if (isHosted(spec)) {
    const sign = s.mcp.authHeader;
    if (spec.auth === "oauth" || ((spec.auth === "header" || spec.auth === "radar") && !sign))
      throw new ServiceError(`${name} signs in through the AI coding tool itself, so a script can't reach it`);
    t = hosted(spec.url, async (retry) => (sign ? await sign(c, { retry }) : {}));
  } else {
    const def = mcpDef(c.cfg, name);
    t = local(spec.command, { ...(spec.env ?? {}), ...(def && spec.secret ? mcpRunEnv(c, def) : {}) });
  }
  try {
    await t.request("initialize", INIT);
    await t.notify("notifications/initialized");
  } catch (e) {
    t.close();
    throw e;
  }
  return { t, reads };
}

/** Every tool the server has, each with whether Radar counts it a read. */
export async function mcpTools(c: ServiceCtx, name: string): Promise<(McpTool & { reads: boolean })[]> {
  const { t, reads } = await openMcp(c, name);
  try {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const r = (await t.request("tools/list", cursor ? { cursor } : {})) as { tools?: McpTool[]; nextCursor?: string };
      tools.push(...(r.tools ?? []));
      cursor = r.nextCursor;
    } while (cursor);
    const listed = tools.map((x) => ({ ...x, reads: reads(x.name) }));
    keepTools(c.home, name, listed);
    return listed;
  } finally {
    t.close();
  }
}

/** Where the tools last listed for each MCP server are kept: each becomes a workflow node type (src/services/nodes.ts). */
export const toolsDir = (home: Home) => join(home.root, "cache", "mcp-tools");

function keepTools(home: Home, server: string, tools: (McpTool & { reads: boolean })[]): void {
  mkdirSync(toolsDir(home), { recursive: true });
  writeFileSync(join(toolsDir(home), `${server}.json`), JSON.stringify(tools));
}

/** Calls one tool. `mayWrite` false refuses a tool Radar doesn't count a read, before anything is sent. */
export async function mcpCall(
  c: ServiceCtx,
  name: string,
  tool: string,
  args: Record<string, unknown>,
  mayWrite: boolean,
): Promise<McpResult> {
  const { t, reads } = await openMcp(c, name);
  try {
    if (!mayWrite && !reads(tool)) throw new ServiceError(`${name}'s ${tool} changes things, and this may only read`);
    return (await t.request("tools/call", { name: tool, arguments: args })) as McpResult;
  } finally {
    t.close();
  }
}
