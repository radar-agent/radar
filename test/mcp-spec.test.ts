// MCP servers in one harness-neutral shape (src/harness/mcp.ts), and what each harness adapter makes of them: Claude
// Code fetches a vault header with Radar's helper and signs in to OAuth itself; Codex can't fetch a header, so it reaches
// that server through Radar's proxy; a local server that needs a secret starts through `radar mcp-run` on both. No credential is in
// any of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import { CodexHarness } from "../src/harness/codex/index.ts";
import type { Tool } from "../src/harness/harness.ts";
import type { McpServerSpec } from "../src/harness/mcp.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { BIN } from "../src/lib/self.ts";

const servers: Record<string, McpServerSpec> = {
  linear: { url: "https://mcp.linear.app/mcp", auth: "header" },
  notion: { url: "https://mcp.notion.com/mcp", auth: "oauth" },
  docs: { url: "https://docs.example.com/mcp", auth: "none" },
  files: { command: ["npx", "-y", "files-mcp"], secret: true },
  plain: { command: ["plain-mcp", "--stdio"], secret: false },
};
const lead = {
  role: "lead",
  system: "s",
  prompt: "",
  cwd: "/tmp",
  tools: ["read"] as Tool[],
  tier: "frontier" as const,
  scratchDir: "/tmp",
  mcp: servers,
};

test("mcp: Claude Code gets every server, a header through Radar's helper and a secret-needing local one through mcp-run", () => {
  const argv = new ClaudeHarness(DEFAULT_CONFIG).interactiveCommand(lead);
  const cfg = JSON.parse(argv[argv.indexOf("--mcp-config") + 1] as string) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(Object.keys(cfg.mcpServers).sort(), ["docs", "files", "linear", "notion", "plain"]);
  assert.match(String(cfg.mcpServers.linear?.headersHelper), /mcp-auth linear$/);
  assert.deepEqual(cfg.mcpServers.notion, { type: "http", url: "https://mcp.notion.com/mcp" });
  assert.deepEqual(cfg.mcpServers.files, { type: "stdio", command: process.execPath, args: [BIN, "mcp-run", "files"] });
  assert.deepEqual(cfg.mcpServers.plain, { type: "stdio", command: "plain-mcp", args: ["--stdio"] });
});

test("mcp: Codex gets every server, a vault-header one through Radar's proxy", () => {
  const s = new CodexHarness(DEFAULT_CONFIG, { listMcp: () => [] }).interactiveCommand(lead).join(" ");
  assert.match(s, /notion=\{url="https:\/\/mcp\.notion\.com\/mcp"\}/);
  assert.match(s, /docs=\{url=/);
  assert.match(s, /files=\{command="[^"]+",args=\["[^"]*radar\.js","mcp-run","files"\]\}/);
  assert.match(s, /linear=\{command="[^"]+",args=\["[^"]*radar\.js","mcp-proxy","linear"\]\}/);
});
