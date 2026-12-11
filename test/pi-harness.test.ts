// pi as a harness (src/harness/pi/index.ts): what it's started with on each of its three paths (a headless run, a worker's
// stream, an attended tab), and its event stream read the same way on both the headless and the worker's path.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { PI_GUARD, PiHarness, parsePiEvents, piAdapter } from "../src/harness/pi/index.ts";
import { harnessNotes } from "../src/harness/registry.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const spec = {
  role: "coder",
  system: "Do the ticket.",
  prompt: "go",
  cwd: "",
  tools: ["read", "bash"] as ("read" | "bash")[],
  tier: "frontier" as const,
  model: "openrouter/z-ai/glm-5.3-flash",
  effort: "high" as const,
  ticket: "rd-aaaaaa",
};
/** The value after a flag. */
const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];

function assertStart(argv: string[], path: string) {
  assert.equal(after(argv, "--model"), "openrouter/z-ai/glm-5.3-flash", `${path}: the model`);
  assert.equal(after(argv, "--thinking"), "high", `${path}: the effort`);
  assert.equal(after(argv, "--extension"), PI_GUARD, `${path}: Radar's guard`);
  assert.ok(argv.includes("--no-mcp"), `${path}: no MCP servers of its own`);
  assert.deepEqual(after(argv, "--tools")?.split(","), ["read", "ls", "bash"], `${path}: only the role's tools`);
}

test("every way pi starts carries the model, the effort as --thinking, and Radar's guard as an extension", () => {
  const h = new PiHarness(w.cfg);
  // A headless run: a stand-in pi on PATH records what it was started with.
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  const argsFile = join(w.dir, "pi-args");
  const done = JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop", usage: { output: 1 } },
  });
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${argsFile}'\nprintf '%s\\n' '${done}'\n`);
  chmodSync(join(bin, "pi"), 0o755);
  const r = h.runHeadless({ ...spec, cwd: w.clone, env: { PATH: `${bin}:/usr/bin:/bin` } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.text, "ok");
  assertStart(readFileSync(argsFile, "utf8").split("\0").slice(0, -1), "headless");
  // A worker's stream, and an attended tab.
  const inTab = { ...spec, cwd: w.clone, scratchDir: w.dir, label: "rd-aaaaaa" };
  assertStart(h.streamCommand(inTab).argv, "stream");
  assertStart(h.interactiveCommand(inTab), "interactive");
  // A role with no tools has none, rather than pi's defaults; no effort asked, no --thinking.
  const bare = h.streamCommand({ ...inTab, tools: [], effort: undefined }).argv;
  assert.ok(bare.includes("--no-tools") && !bare.includes("--tools"));
  assert.equal(bare.includes("--thinking"), false);
});

test("pi's own failure ends a worker's run as it ends a headless one; a message that then succeeds clears it", () => {
  const parse = new PiHarness(w.cfg).streamCommand({ ...spec, cwd: w.clone, scratchDir: w.dir }).parse;
  const failure = [
    JSON.stringify({ type: "error", error: "No API key found for openrouter" }),
    JSON.stringify({ type: "error", error: { message: "429 Rate limit exceeded" } }),
    JSON.stringify({ error: "connection refused" }),
  ];
  for (const line of failure) {
    const headless = parsePiEvents(line).error;
    assert.ok(headless, line);
    assert.equal(parse(line)?.error, headless, `the stream reads ${line} as the headless run does`);
  }
  assert.equal(
    parsePiEvents(failure[1] as string).error,
    "429 Rate limit exceeded",
    "an error object gives its message, not [object Object]",
  );
  const ok = JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", usage: { output: 3 } },
  });
  assert.equal(parsePiEvents([failure[0], ok].join("\n")).error, null);
  assert.equal(parse(ok)?.error, "", "the worker clears it too");
  assert.equal(
    parse(JSON.stringify({ type: "tool_execution_start", toolName: "read", toolCallId: "c-1", args: { path: "a.ts" } }))?.error,
    undefined,
    "an ordinary line is no failure",
  );
});

test("pi takes Radar's MCP servers (through Radar's extension), so its switch says nothing about MCP", () => {
  assert.equal(piAdapter.supports.mcp, true);
  assert.ok(!harnessNotes(piAdapter).some((n) => /MCP/.test(n)));
});
