// The harness registry: every adapter declares what it is and what it supports, Radar's guardrails speak each
// harness's hook format, and Codex is driven entirely through its adapter.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tell } from "../src/conductor/tell.ts";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import { CodexHarness, parseCodexEvents, patchCalls, toml } from "../src/harness/codex/index.ts";
import type { HarnessAdapter, Tool } from "../src/harness/harness.ts";
import { ownCommand } from "../src/harness/kit.ts";
import { ADAPTERS, adapter, harnessModel, vetoWarning } from "../src/harness/registry.ts";
import { parseRoute, routeText } from "../src/harness/routes.ts";
import { handleHook } from "../src/hook/hook.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { decide, normalizeAll } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("every adapter says what it is and what it supports, and none shares a name", () => {
  assert.deepEqual(
    ADAPTERS.map((a) => a.name),
    ["claude", "pi", "codex", "grok"],
  );
  for (const a of ADAPTERS) {
    assert.ok(a.label && a.install && a.efforts.length, `${a.name}: label, install hint, effort levels`);
    assert.ok(["hard", "advisory", "none"].includes(a.supports.veto));
    // A harness that steers must say where messages ride, and answer on that hook.
    if (a.supports.steer) assert.ok(a.hook.steerOn, `${a.name} steers, so it names the hook that carries messages`);
  }
  assert.throws(() => adapter("nope"), /Radar knows claude, pi, codex, grok/);
});

test("configurations name any registered harness; each adapter says what --model gets", () => {
  const r = parseRoute("codex/subscription/gpt-6.2-sol@high");
  assert.deepEqual(r, { harness: "codex", connection: "subscription", model: "gpt-6.2-sol", effort: "high" });
  assert.equal(routeText(r), "codex/subscription/gpt-6.2-sol@high");
  assert.equal(harnessModel(r), "gpt-6.2-sol");
  assert.equal(
    harnessModel(parseRoute("codex/openrouter/deepseek/deepseek-v3.2")),
    "deepseek/deepseek-v3.2",
    "the connection travels separately",
  );
  assert.equal(
    harnessModel(parseRoute("pi/openrouter/deepseek/deepseek-v3.2")),
    "openrouter/deepseek/deepseek-v3.2",
    "pi takes provider/model",
  );
});

test("a harness without a hard veto gets a warning on roles that change things, never a block", () => {
  const fake: HarnessAdapter = {
    ...adapter("pi"),
    name: "acp-test",
    label: "ACP Test",
    supports: { ...adapter("pi").supports, veto: "advisory" },
  };
  ADAPTERS.push(fake);
  try {
    assert.match(String(vetoWarning("acp-test", true)), /ACP Test can't be stopped before a tool call runs/);
    assert.equal(vetoWarning("acp-test", false), null, "read-only roles: nothing to warn about");
    for (const a of ["claude", "pi", "codex"]) assert.equal(vetoWarning(a, true), null, `${a} has a hard veto`);
  } finally {
    ADAPTERS.pop();
  }
});

test("Codex's hook: a shell command or a patch is checked against the same policy, and denied in Codex's own format", () => {
  const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env: { RADAR_ROLE: "coder" } };
  const ask = (tool_name: string, command: string) =>
    handleHook(
      c,
      "pre-tool",
      "codex",
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input: { command }, cwd: "/tmp/x" }),
    );
  assert.equal(ask("Bash", "ls -la"), "", "allowed: nothing to say");
  const push = JSON.parse(ask("Bash", "git push origin main"));
  assert.deepEqual(
    Object.keys(push.hookSpecificOutput).sort(),
    ["hookEventName", "permissionDecision", "permissionDecisionReason"],
    "exactly the three fields Codex accepts",
  );
  assert.equal(push.hookSpecificOutput.permissionDecision, "deny");
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: .env\n+SECRET=1\n*** End Patch";
  assert.deepEqual(patchCalls(patch), [
    { name: "Edit", input: { file_path: "src/a.ts" } },
    { name: "Write", input: { file_path: ".env" } },
  ]);
  assert.match(
    JSON.parse(ask("apply_patch", patch)).hookSpecificOutput.permissionDecisionReason,
    /\.env/,
    "one bad file denies the whole patch",
  );
  assert.equal(ask("apply_patch", "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** End Patch"), "");
  assert.equal(normalizeAll("codex", { tool_name: "Bash", tool_input: { command: "ls" } })[0]?.tool, "bash");
});

test("a reviewer on Codex reads through the shell: read-only commands stand in for its read tools, nothing else does", () => {
  const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env: { RADAR_ROLE: "code-reviewer" } };
  const ask = (command: string) =>
    handleHook(c, "pre-tool", "codex", JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/tmp/x" }));
  for (const cmd of [
    "cat math.ts",
    "rg -l sub src",
    "git diff main...HEAD",
    "find . -name '*.ts' | head",
    "cat package.json 2>/dev/null || echo none",
  ])
    assert.equal(ask(cmd), "", cmd);
  for (const cmd of ["rm -rf src", "sed -i s/a/b/ math.ts", "echo x > math.ts", "pnpm install", "git commit -am x"])
    assert.match(ask(cmd), /"deny"/, cmd);
});

test("Codex hears a message for its worker after its next tool call, and the lead's briefing as added context", () => {
  const t = createTicket(w.db, "human:me", { title: "codex worker" });
  const { epoch } = claim(w.db, "conductor", t.id, "w", 600_000);
  tell(w.db, "human:me via lead", t.id, "Keep the old API too.");
  const c = {
    home: w.home,
    db: w.db,
    log: consoleLogger("t", "off"),
    env: { RADAR_ROLE: "coder", RADAR_TICKET: t.id, RADAR_EPOCH: String(epoch) },
  };
  assert.equal(
    handleHook(c, "pre-tool", "codex", JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/tmp" })),
    "",
    "not on the pre-tool reply",
  );
  const post = JSON.parse(handleHook(c, "post-tool", "codex", JSON.stringify({ tool_name: "Bash" })));
  assert.equal(post.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(post.hookSpecificOutput.additionalContext, /From the lead: Keep the old API too\./);
  assert.equal(handleHook(c, "post-tool", "codex", "{}"), "", "delivered once");
});

test("Codex's event stream: the last message, usage with cached input apart, and the failure that ends a turn", () => {
  // Recorded from codex-cli 0.172 (`codex exec --json`), on OpenRouter.
  const ok = [
    '{"type":"thread.started","thread_id":"01a2"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `x` not found."}}',
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc \'wc -c a.txt\'","aggregated_output":"3 a.txt\\n","exit_code":0,"status":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"3 bytes."}}',
    '{"type":"turn.completed","usage":{"input_tokens":28586,"cached_input_tokens":22592,"cache_write_input_tokens":0,"output_tokens":277,"reasoning_output_tokens":136}}',
  ].join("\n");
  const p = parseCodexEvents(ok);
  assert.deepEqual(
    [p.text, p.error, p.thread, p.usage.input, p.usage.cacheRead, p.usage.output],
    ["3 bytes.", null, "01a2", 5994, 22592, 277],
    "a warning item isn't a failure",
  );
  const capped = parseCodexEvents(
    '{"type":"turn.started"}\n{"type":"error","message":"You hit your spend cap set in your workspace. Increase your spend cap to continue."}\n{"type":"turn.failed","error":{"message":"You hit your spend cap set in your workspace. Increase your spend cap to continue."}}',
  );
  assert.match(String(capped.error), /spend cap/);
});

test("Codex's event stream: the last turn's outcome decides, so a run that recovered from an error succeeds", () => {
  // Codex reports each retry as a top-level error ("Reconnecting... 1/5", recorded from codex-cli 0.172) and goes on.
  const retry =
    '{"type":"error","message":"Reconnecting... 1/5 (stream disconnected before completion: error sending request for url (https://api.openai.com/v1/responses))"}';
  const done =
    '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"done"}}\n{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2}}';
  const failed = '{"type":"turn.failed","error":{"message":"stream disconnected before completion"}}';
  const runOf = (...lines: string[]) => parseCodexEvents(['{"type":"thread.started","thread_id":"t"}', ...lines].join("\n"));
  assert.equal(runOf('{"type":"turn.started"}', retry, done).error, null, "a retry that recovered isn't a failure");
  assert.equal(
    runOf('{"type":"turn.started"}', failed, '{"type":"turn.started"}', done).error,
    null,
    "a later turn that completed decides",
  );
  assert.equal(
    runOf('{"type":"turn.started"}', done, '{"type":"turn.started"}', failed).error,
    "stream disconnected before completion",
    "the last turn failed",
  );
  assert.match(
    String(runOf('{"type":"turn.started"}', done, retry).error),
    /Reconnecting/,
    "an error after the final completed turn still fails",
  );
  assert.equal(runOf('{"type":"turn.started"}', retry, done).text, "done");

  // The same in a worker's stream: a completed turn clears the error an earlier line reported (as pi's does).
  const stream = new CodexHarness(DEFAULT_CONFIG).streamCommand({
    role: "coder",
    system: "x",
    prompt: "go",
    cwd: "/tmp",
    tools: ["read"],
    tier: "small",
    scratchDir: "/tmp",
  });
  assert.match(String(stream.parse(retry)?.error), /Reconnecting/);
  const end = stream.parse('{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2}}');
  assert.equal(end?.error, "", "cleared");
  assert.equal(stream.parse('{"type":"turn.completed"}')?.error, "", "a completed turn without usage still counts");
});

test("the lead gets Claude Code's Artifact tools (and ToolSearch, which loads the deferred ones); workers don't", () => {
  const h = new ClaudeHarness(DEFAULT_CONFIG);
  const argvFor = (role: string) => {
    const r = loadRole(w.home, role);
    return h.interactiveCommand({ role, system: "x", prompt: "", cwd: "/tmp", tools: r.tools, tier: "frontier", scratchDir: w.dir });
  };
  const toolsOf = (argv: string[]) => (argv[argv.indexOf("--tools") + 1] ?? "").split(",");
  const lead = argvFor("lead");
  for (const t of ["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck", "ToolSearch"]) {
    assert.ok(toolsOf(lead).includes(t), `the lead has ${t}`);
    assert.ok(lead.slice(lead.indexOf("--allowedTools")).includes(t), `${t} runs without a permission prompt`);
  }
  assert.ok(!toolsOf(argvFor("coder")).some((t) => t.startsWith("Artifact")), "a worker publishes nothing to claude.ai");
  assert.equal(
    decide({ tool: "other", name: "Artifact", input: { file_path: "/tmp/report.html" }, cwd: "/tmp" }, loadRole(w.home, "lead"), w.home)
      .allow,
    true,
  );
});

test("Codex starts with Radar's hooks, instructions and sandbox on the command line, never your config", () => {
  const h = new CodexHarness(DEFAULT_CONFIG);
  const spec = {
    role: "researcher",
    system: 'Say "hi".\nThen stop.',
    prompt: "go",
    cwd: "/tmp",
    tools: ["read", "grep"] as const,
    tier: "small" as const,
    model: "gpt-6.2-sol",
    connection: "openrouter",
    effort: "minimal" as const,
    scratchDir: "/tmp",
    env: { RADAR_HOME: "/r" },
  };
  const argv = h.streamCommand({ ...spec, tools: [...spec.tools] }).argv;
  const s = argv.join(" ");
  assert.ok(argv.includes("--ignore-user-config") && argv.includes("--dangerously-bypass-hook-trust"));
  assert.match(
    s,
    /hooks\.Stop=\[\{hooks=\[\{type="command",command="[^"]* hook stop --harness codex"/,
    "the lead's news at its turn's end",
  );
  assert.match(
    s,
    /hooks\.PreToolUse=\[\{matcher="\.\*",hooks=\[\{type="command",command="[^"]* hook pre-tool --harness codex \|\| \{ echo \\"[^"]*\\" >&2; exit 2; \}",timeout=60\}\]\}\]/,
    "the guardrail fails closed",
  );
  assert.ok(argv.includes(`developer_instructions=${JSON.stringify(spec.system)}`), "Radar's prompt, as a TOML string");
  assert.deepEqual(
    argv.slice(argv.indexOf("-s"), argv.indexOf("-s") + 2),
    ["-s", "read-only"],
    "a role that changes nothing runs in Codex's read-only sandbox",
  );
  const coder = h.streamCommand({ ...spec, role: "coder", tools: ["read", "edit", "bash"] }).argv;
  assert.deepEqual(
    coder.slice(coder.indexOf("-s"), coder.indexOf("-s") + 2),
    ["-s", "danger-full-access"],
    "a coder commits in its checkout: Radar's hook is its boundary, as for Claude Code and pi",
  );
  assert.ok(argv.includes('model_reasoning_effort="low"'), "Codex's lowest level stands in for off and minimal");
  assert.ok(argv.includes('model_provider="openrouter"') && s.includes('env_key="RADAR_CODEX_KEY"'));
  assert.ok(argv.includes('web_search="disabled"'), "its web search isn't hooked: off unless the role uses the web");
  assert.equal(toml({ a: "x", "b.c": [1, true] }), '{a="x","b.c"=[1,true]}');
});

test("Codex as the lead (the interactive app) never takes its provider, key or MCP servers from your config either", () => {
  // The interactive app rejects --ignore-user-config (codex-cli 0.172: "unexpected argument") and reads your
  // config.toml, so what would change where the work goes is pinned. A fake codex lists your MCP servers as Codex does.
  const bin = join(w.dir, "fakebin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
if [ "$1 $2" = "mcp list" ]; then printf '[{"name":"personal","enabled":true},{"name":"github","enabled":true},{"name":"bad name","enabled":true}]'; exit 0; fi
exit 1
`,
  );
  chmodSync(join(bin, "codex"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const h = new CodexHarness(DEFAULT_CONFIG);
    const lead = {
      role: "lead",
      system: "You lead.",
      prompt: "",
      cwd: w.dir,
      tools: ["read", "bash"] as Tool[],
      tier: "frontier" as const,
      scratchDir: w.dir,
      mcp: { github: { command: ["gh-mcp"], secret: false } },
    };
    const wrapped = h.interactiveCommand({ ...lead, connection: "subscription", session: { id: "lead-1", resume: false } });
    assert.ok(wrapped.join(" ").includes("telemetry-sink --harness codex --key lead-1 --"), "its telemetry is filed under Radar's id");
    const sub = ownCommand(wrapped);
    const s = sub.join(" ");
    assert.equal(sub[0], "codex");
    assert.ok(!sub.includes("--ignore-user-config"), "the interactive app would refuse to start");
    assert.ok(sub.includes("--no-daemon"), "its own process, with the environment Radar gave it, never a shared background server");
    assert.ok(sub.includes('model_provider="openai"'), "your config's model_provider can't send the plan's work elsewhere");
    assert.ok(!s.includes("model_providers."), "no provider of Radar's on the plan");
    assert.ok(sub.includes("mcp_servers.personal.enabled=false"), "your own MCP servers are off");
    assert.ok(!s.includes("mcp_servers.github.enabled"), "one Radar passes itself stays on");
    assert.ok(!s.includes("bad name"));
    assert.match(s, /mcp_servers=\{github=\{command="gh-mcp"/);
    assert.match(s, /hooks\.PreToolUse=/);
    assert.ok(sub.includes('web_search="disabled"') && sub.includes('approval_policy="never"'));
    // On an OpenAI key, the interactive app reads neither CODEX_API_KEY (exec's alone) nor OPENAI_API_KEY (only its
    // sign-in screen): a provider of Radar's carries the key, or the lead would run on your ChatGPT login.
    const api = h.interactiveCommand({ ...lead, connection: "api" });
    assert.ok(api.includes('model_provider="openai-api"'));
    assert.ok(
      api.includes(
        'model_providers.openai-api={name="OpenAI API",base_url="https://api.openai.com/v1",env_key="RADAR_CODEX_KEY",wire_api="responses"}',
      ),
    );
    assert.ok(
      api.join(" ").includes('shell_environment_policy.exclude=["RADAR_CODEX_KEY","CODEX_API_KEY","OPENAI_API_KEY"]'),
      "the key stays out of the agent's shell",
    );
    // Headless keeps OpenAI's own provider, where exec reads CODEX_API_KEY.
    const exec = h.streamCommand({ ...lead, role: "coder", connection: "api", prompt: "go" }).argv;
    assert.ok(exec.includes('model_provider="openai"') && !exec.join(" ").includes("model_providers."));

    // Codex can't list them (or answers something else): nothing is switched off, and the lead still starts.
    writeFileSync(join(bin, "codex"), "#!/bin/sh\necho 'error: no such command' >&2; exit 2\n");
    assert.ok(
      !h
        .interactiveCommand({ ...lead, connection: "subscription" })
        .join(" ")
        .includes(".enabled=false"),
    );
  } finally {
    process.env.PATH = path;
  }
});

test("how Codex lists your MCP servers is the harness's to be given: a test passes its own, and the CLI never starts", () => {
  const asked: string[] = [];
  const h = new CodexHarness(DEFAULT_CONFIG, {
    listMcp: (cwd) => {
      asked.push(cwd);
      return ["mine", "github", 7, "bad name"];
    },
  });
  const lead = {
    role: "lead",
    system: "You lead.",
    prompt: "",
    cwd: w.dir,
    tools: ["read"] as Tool[],
    tier: "frontier" as const,
    scratchDir: w.dir,
    mcp: { github: { command: ["gh-mcp"], secret: false } },
  };
  const argv = h.interactiveCommand(lead);
  assert.deepEqual(asked, [w.dir], "asked once, for the lead's folder");
  assert.ok(argv.includes("mcp_servers.mine.enabled=false"), "yours, off");
  assert.ok(
    !argv.join(" ").includes("mcp_servers.github.enabled") && !argv.join(" ").includes("bad name"),
    "Radar's own stays on; a name Codex can't take is skipped",
  );
  assert.ok(
    !new CodexHarness(DEFAULT_CONFIG, { listMcp: () => null }).interactiveCommand(lead).join(" ").includes(".enabled=false"),
    "can't list: none off",
  );
  assert.equal(asked.length, 1, "a headless run never lists them");
  h.streamCommand({ ...lead, role: "coder", prompt: "go" });
  assert.equal(asked.length, 1);
});

test("a Codex connection on a key takes it from Radar's vault, and says so when it's missing", () => {
  assert.throws(
    () => adapter("codex").connectionEnv(w, parseRoute("codex/openrouter/deepseek/deepseek-v3.2")),
    /OPENROUTER_API_KEY in Radar's vault/,
  );
  assert.deepEqual(
    adapter("codex").connectionEnv(w, parseRoute("codex/subscription/gpt-6.2-sol")),
    { CODEX_API_KEY: "", OPENAI_API_KEY: "" },
    "on the plan, keys your shell exports are withheld",
  );
  setSecret(w, "human:me", "OPENAI_API_KEY", "cmd:printf sk-test-0000");
  assert.deepEqual(
    adapter("codex").connectionEnv(w, parseRoute("codex/api/gpt-6.2-sol")),
    { CODEX_API_KEY: "sk-test-0000", RADAR_CODEX_KEY: "sk-test-0000", OPENAI_API_KEY: "" },
    "exec reads CODEX_API_KEY; the interactive app's provider, RADAR_CODEX_KEY",
  );
});
