// A one-shot role's answer as a value of a shape (src/harness/reply.ts): held to its schema by a harness that can
// (Claude Code's --json-schema, pi's reply tool), asked for in the prompt on one that can't, and checked against the
// schema whichever answered. A reviewer that wrote a sentence with a brace after its JSON used to fail the gate.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Type } from "typebox";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import type { Harness, RunResult, RunSpec } from "../src/harness/harness.ts";
import { runRole } from "../src/harness/index.ts";
import { PI_REPLY_TOOL, PiHarness } from "../src/harness/pi/index.ts";
import { jsonValues, readReply } from "../src/harness/reply.ts";
import { consoleLogger, type Logger } from "../src/lib/log.ts";
import { REVIEW } from "../src/review/replies.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const SHAPE = Type.Object({ findings: Type.Array(Type.Object({ file: Type.String() })) });
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };

test("a reply with a sentence holding a brace after its JSON is read as its JSON", () => {
  const text = '{"findings": []}\n\nI found no defects; the parser handles {"a": 1} and } on its own.';
  const r = readReply(REVIEW, { text });
  assert.deepEqual(r, { ok: true, value: { findings: [] } });
});

test("the value that fits wins: a brace in prose before the answer isn't taken for it", () => {
  const text = 'The default is `{}`, see [1].\n\n```json\n{"findings": [{"file": "a.ts"}]}\n```';
  assert.deepEqual(readReply(SHAPE, { text }), { ok: true, value: { findings: [{ file: "a.ts" }] } });
});

test("strings keep their braces and escaped quotes", () => {
  const text = '{"findings": [{"file": "a \\"{\\" b}.ts"}]} trailing }';
  assert.deepEqual(jsonValues(text)[0], { findings: [{ file: 'a "{" b}.ts' }] });
});

test("an answer that doesn't fit isn't read as an empty one", () => {
  const prose = readReply(REVIEW, { text: "I found no defects in this change." });
  assert.equal(prose.ok, false);
  assert.match((prose as { error: string }).error, /no JSON/);
  const wrong = readReply(REVIEW, { text: '{"verdict": "pass"}' });
  assert.equal(wrong.ok, false, "no findings array is not 'no findings'");
  assert.match((wrong as { error: string }).error, /findings/);
});

test("what a harness held to the schema is used before its text", () => {
  const r = readReply(SHAPE, { reply: { findings: [{ file: "held.ts" }] }, text: '{"findings": [{"file": "text.ts"}]}' });
  assert.deepEqual(r, { ok: true, value: { findings: [{ file: "held.ts" }] } });
});

/** A stand-in harness under an adapter's name: records what it was asked, answers `out`. */
function stand(name: "claude" | "nobody", out: Partial<RunResult>): { h: Harness; specs: RunSpec[] } {
  const specs: RunSpec[] = [];
  const h = {
    name,
    available: () => true,
    runHeadless: (spec: RunSpec): RunResult => {
      specs.push(spec);
      return { ok: true, text: "", usage: NO_USAGE, model: null, ms: 1, ...out };
    },
    interactiveCommand: () => [],
    streamCommand: () => ({ argv: [], parse: () => null }),
  } as unknown as Harness;
  return { h, specs };
}
const ctx = (h: Harness) => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("test", "off"), harness: h });

test("runRole hands a harness that holds replies the schema, and returns its value checked", () => {
  const { h, specs } = stand("claude", { reply: { findings: [{ file: "a.ts" }] }, text: "done" });
  const r = runRole(ctx(h), { role: "code-reviewer", task: "Review.", input: "diff", reply: SHAPE });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.reply, { findings: [{ file: "a.ts" }] });
  assert.equal(specs[0]?.reply?.type, "object", "the schema, as plain JSON Schema");
  assert.doesNotMatch(specs[0]?.prompt ?? "", /JSON Schema/, "not asked again in the prompt");
});

test("runRole asks a harness that can't hold replies in the prompt, and reads its text", () => {
  const { h, specs } = stand("nobody", { text: 'Here you go:\n{"findings": []}\nThat {is} all.' });
  const r = runRole(ctx(h), { role: "code-reviewer", task: "Review.", input: "diff", reply: SHAPE });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.reply, { findings: [] });
  assert.equal(specs[0]?.reply, undefined);
  assert.match(specs[0]?.prompt ?? "", /JSON Schema/);
});

/** A logger that keeps its warnings. */
function warnings(): { log: Logger; seen: string[] } {
  const seen: string[] = [];
  const log: Logger = { debug() {}, info() {}, warn: (_e, m) => void seen.push(m), error() {}, with: () => log };
  return { log, seen };
}

test("a run whose answer doesn't fit its shape fails, saying why, and logs it; one that fits logs nothing", () => {
  const bad = warnings();
  const { h } = stand("claude", { reply: { verdict: "pass" }, text: "" });
  const r = runRole({ ...ctx(h), log: bad.log }, { role: "code-reviewer", task: "Review.", input: "diff", reply: SHAPE });
  assert.equal(r.ok, false);
  assert.equal(r.reply, undefined);
  assert.match(r.error ?? "", /unusable reply: .*findings/);
  assert.equal(bad.seen.filter((m) => /wasn't usable: unusable reply/.test(m)).length, 1);

  const good = warnings();
  const ok = stand("claude", { reply: { findings: [] }, text: "" });
  assert.equal(runRole({ ...ctx(ok.h), log: good.log }, { role: "code-reviewer", task: "Review.", input: "diff", reply: SHAPE }).ok, true);
  assert.deepEqual(
    good.seen.filter((m) => /usable/.test(m)),
    [],
    "a reply that fits isn't called unusable",
  );
});

/** A stand-in CLI on PATH: keeps its arguments (NUL-separated) and environment, and prints `out`. */
function fakeCli(name: string, out: string): { argv: () => string[]; env: () => string; restore: () => void } {
  const bin = join(w.dir, `bin-${name}`);
  mkdirSync(bin, { recursive: true });
  const args = join(w.dir, `${name}-args`);
  const env = join(w.dir, `${name}-env`);
  const reply = join(w.dir, `${name}-out`);
  writeFileSync(reply, out);
  // pi's reply tool reads its schema while it runs: copy it, to show it was there.
  writeFileSync(
    join(bin, name),
    `#!/bin/sh\nprintf '%s\\0' "$@" > '${args}'\nenv > '${env}'\n[ -n "$RADAR_REPLY_SCHEMA" ] && cat "$RADAR_REPLY_SCHEMA" > '${env}.schema'\ncat >/dev/null\ncat '${reply}'\n`,
  );
  chmodSync(join(bin, name), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  return {
    argv: () => readFileSync(args, "utf8").split("\0").slice(0, -1),
    env: () => readFileSync(env, "utf8"),
    restore: () => {
      process.env.PATH = path;
    },
  };
}
const spec = (reply?: Record<string, unknown>): RunSpec => ({
  role: "code-reviewer",
  system: "Review.",
  prompt: "go",
  cwd: "",
  tools: [],
  tier: "frontier",
  ...(reply ? { reply } : {}),
});

test("Claude Code is given the schema as --json-schema and its structured_output is the reply", () => {
  const schema = { type: "object", properties: { findings: { type: "array" } }, required: ["findings"] };
  const cli = fakeCli(
    "claude",
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '{"findings":[]}', structured_output: { findings: [] } }),
  );
  try {
    const r = new ClaudeHarness(w.cfg).runHeadless({ ...spec(schema), cwd: w.clone, env: { PATH: process.env.PATH ?? "" } });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.reply, { findings: [] });
    const argv = cli.argv();
    assert.deepEqual(JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? ""), schema);
  } finally {
    cli.restore();
  }
});

test("pi is given the reply tool and its schema, and the tool's arguments are the reply", () => {
  const schema = { type: "object", properties: { findings: { type: "array" } }, required: ["findings"] };
  const events = [
    { type: "tool_execution_start", toolName: PI_REPLY_TOOL, toolCallId: "c1", args: { findings: [] } },
    { type: "tool_execution_end", toolName: PI_REPLY_TOOL, toolCallId: "c1", result: { content: [] } },
    { type: "message_end", message: { role: "assistant", content: [], stopReason: "toolUse", usage: { output: 1 } } },
  ];
  const cli = fakeCli("pi", `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  try {
    const r = new PiHarness(w.cfg).runHeadless({ ...spec(schema), cwd: w.clone, env: { PATH: process.env.PATH ?? "" } });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.reply, { findings: [] });
    const argv = cli.argv();
    assert.deepEqual(argv[argv.indexOf("--tools") + 1]?.split(","), [PI_REPLY_TOOL], "the reply tool, though the role has no others");
    assert.ok(!argv.includes("--no-tools"));
    const file = /RADAR_REPLY_SCHEMA=(.*)/.exec(cli.env())?.[1] ?? "";
    assert.deepEqual(JSON.parse(readFileSync(join(w.dir, "pi-env.schema"), "utf8")), schema, "the schema was there while it ran");
    assert.equal(existsSync(file), false, "and is gone after");
  } finally {
    cli.restore();
  }
});

test("Radar's pi extension registers the reply tool from the schema, ending the run when it's called", async () => {
  const file = join(w.dir, "schema.json");
  writeFileSync(file, JSON.stringify({ type: "object", properties: { a: { type: "string" } } }));
  const saved = { ...process.env };
  try {
    process.env.RADAR_REPLY_SCHEMA = file;
    process.env.RADAR_ROLE = "code-reviewer";
    process.env.RADAR_TICKET = "rd-aaaaaa";
    const tools: { name: string; parameters: unknown; execute: () => Promise<{ terminate?: boolean }> }[] = [];
    const pi = { on: () => {}, registerTool: (t: (typeof tools)[number]) => void tools.push(t) };
    (await import(`../defaults/harness/pi/radar-guard.ts?${Math.random()}`)).default(pi);
    assert.equal(tools[0]?.name, PI_REPLY_TOOL);
    assert.deepEqual(tools[0]?.parameters, { type: "object", properties: { a: { type: "string" } } });
    assert.equal((await tools[0]?.execute())?.terminate, true);
    delete process.env.RADAR_REPLY_SCHEMA;
    const none: unknown[] = [];
    (await import(`../defaults/harness/pi/radar-guard.ts?${Math.random()}`)).default({
      on: () => {},
      registerTool: (t: unknown) => none.push(t),
    });
    assert.equal(none.length, 0, "no schema, no reply tool");
  } finally {
    process.env = saved;
  }
});
