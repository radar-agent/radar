// Radar's MCP servers for pi. pi starts with --no-mcp (your own pi MCP servers stay out of Radar's agents), so this
// extension is the client: it starts each server Radar names, over stdio, and registers each of its tools as
// `mcp__<server>__<tool>`, the name Claude Code gives it, so Radar's guardrail judges a call the same on every harness.
// A hosted server arrives as `radar mcp-proxy <name>`, which adds Radar's sign-in; a local one as its command, or
// `radar mcp-run <name>` when it needs a secret. No credential passes through here.
// Loaded with `pi --extension <this file> --radar-mcp <servers.json>`, where the file is
// `{ "<server>": { "command": "…", "args": […], "env"?: {…} } }`. pi switches the tools on because Radar names
// `mcp__<server>__*` in --tools.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Launch = { command: string; args?: string[]; env?: Record<string, string> };
type McpTool = { name: string; description?: string; inputSchema?: Record<string, unknown> };
type Content = { type: string; text?: string; data?: string; mimeType?: string; resource?: { text?: string; uri?: string } };

/** How long a server has to start and list its tools, and a call to answer. */
const START_MS = 30_000;
const CALL_MS = 5 * 60_000;

/** A JSON-RPC client over one server's stdin and stdout (newline-delimited, as MCP's stdio transport has it). */
export class StdioClient {
  private next = 1;
  private readonly waiting = new Map<number, { done: (r: unknown) => void; fail: (e: Error) => void }>();
  private readonly child: ChildProcess;
  private exited: string | null = null;
  readonly name: string;

  constructor(name: string, l: Launch) {
    this.name = name;
    this.child = spawn(l.command, l.args ?? [], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...l.env } });
    this.child.on("error", (e) => this.end(e.message));
    this.child.on("exit", (code) => this.end(`it exited (${code ?? "signal"})`));
    createInterface({ input: this.child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
      let m: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        m = JSON.parse(line);
      } catch {
        return; // a server's own log line
      }
      const w = m.id === undefined ? undefined : this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id as number);
      if (m.error) w.fail(new Error(m.error.message ?? "the server refused"));
      else w.done(m.result);
    });
  }

  private end(why: string) {
    this.exited = why;
    for (const w of this.waiting.values()) w.fail(new Error(`${this.name}: ${why}`));
    this.waiting.clear();
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.exited) return Promise.reject(new Error(`${this.name}: ${this.exited}`));
    const id = this.next++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error(`${this.name} didn't answer ${method} within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.waiting.set(id, {
        done: (r) => {
          clearTimeout(timer);
          done(r);
        },
        fail: (e) => {
          clearTimeout(timer);
          fail(e);
        },
      });
      this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string) {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  close() {
    this.child.kill();
  }
}

/** Starts a server and lists its tools. */
export async function connect(name: string, l: Launch): Promise<{ client: StdioClient; tools: McpTool[] }> {
  const client = new StdioClient(name, l);
  try {
    await client.request(
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "radar-pi", version: "1" } },
      START_MS,
    );
    client.notify("notifications/initialized");
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const r = (await client.request("tools/list", cursor ? { cursor } : {}, START_MS)) as { tools?: McpTool[]; nextCursor?: string };
      tools.push(...(r.tools ?? []));
      cursor = r.nextCursor;
    } while (cursor);
    return { client, tools };
  } catch (e) {
    client.close();
    throw e;
  }
}

/** An MCP tool result as pi's: text and images kept, anything else as its text or JSON. A result the server marks as an
 *  error is thrown, so pi shows the call as failed. */
export function toPi(r: { content?: Content[]; isError?: boolean; structuredContent?: unknown }) {
  const content = (r.content ?? []).map((c) =>
    c.type === "text"
      ? { type: "text", text: c.text ?? "" }
      : c.type === "image" && c.data
        ? { type: "image", data: c.data, mimeType: c.mimeType ?? "image/png" }
        : { type: "text", text: c.resource?.text ?? JSON.stringify(c) },
  );
  if (!content.length && r.structuredContent !== undefined) content.push({ type: "text", text: JSON.stringify(r.structuredContent) });
  if (r.isError) throw new Error(content.map((c) => ("text" in c ? c.text : "")).join("\n") || "the tool failed");
  return { content, details: {} };
}

export const toolName = (server: string, tool: string) => `mcp__${server}__${tool}`;

// biome-ignore lint/suspicious/noExplicitAny: pi's ExtensionAPI isn't a dependency of Radar.
export default async function (pi: any, argv: string[] = process.argv) {
  pi.registerFlag("radar-mcp", { type: "string", description: "Radar's MCP servers for this run (a JSON file)" });
  // Read from the command line, not getFlag: pi parses an extension's flags after loading it, and the tools must be
  // registered while it loads, before pi applies --tools, or they stay off.
  const at = argv.indexOf("--radar-mcp");
  const file = at >= 0 ? argv[at + 1] : undefined;
  if (!file) return;
  const servers = JSON.parse(readFileSync(file, "utf8")) as Record<string, Launch>;
  const clients: StdioClient[] = [];
  // All at once: one slow server doesn't hold up the others, and one that fails is left out.
  await Promise.all(
    Object.entries(servers).map(async ([server, launch]) => {
      try {
        const { client, tools } = await connect(server, launch);
        clients.push(client);
        for (const t of tools)
          pi.registerTool({
            name: toolName(server, t.name),
            label: `${server}: ${t.name}`,
            description: t.description ?? `${t.name}, from ${server}`,
            parameters: t.inputSchema ?? { type: "object", properties: {} },
            async execute(_id: string, params: unknown) {
              return toPi((await client.request("tools/call", { name: t.name, arguments: params ?? {} }, CALL_MS)) as never);
            },
          });
      } catch (e) {
        process.stderr.write(`radar: ${server}'s tools aren't available in this session: ${(e as Error).message}\n`);
      }
    }),
  );
  pi.on("session_shutdown", async () => {
    for (const c of clients) c.close();
  });
}
