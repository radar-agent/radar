// The review gate's second reviewer, Codex, starts like every other agent: only on a configuration the person's
// switches allow (codex/subscription or codex/api), never past the privacy switch, a hold or a spending cap.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { recordUsage } from "../src/harness/index.ts";
import type { Route } from "../src/harness/routes.ts";
import type { Config } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { codexBlocked, codexReview, reviewTwice } from "../src/review/gate.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { CODEX_KEY, codexService, LEGACY_CODEX_KEY } from "../src/services/codex.ts";
import { setOption } from "../src/services/service.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const sub: Route = { harness: "codex", connection: "subscription", model: null, effort: null };
const api: Route = { harness: "codex", connection: "api", model: null, effort: null };
const withCatalog = (catalog: Config["catalog"]): Config => ({ ...w.cfg, catalog });

test("Codex reviews only on a configuration the person's switches allow", () => {
  assert.equal(codexBlocked({ db: w.db, cfg: w.cfg }, sub), null, "on by default, like any installed harness");
  assert.match(
    codexBlocked({ db: w.db, cfg: withCatalog({ harnesses: { codex: { enabled: false } } }) }, sub) ?? "",
    /Codex is switched off/,
  );
  const connOff = withCatalog({ connections: { "codex/subscription": { enabled: false } } });
  assert.match(codexBlocked({ db: w.db, cfg: connOff }, sub) ?? "", /codex\/subscription is switched off/);
  assert.equal(codexBlocked({ db: w.db, cfg: connOff }, api), null, "the other connection is still allowed");
});

test("the privacy switch stops Codex on a ChatGPT plan that may train, until the person checks it", () => {
  const priv = withCatalog({ privacy: { noTraining: true } });
  assert.match(codexBlocked({ db: w.db, cfg: priv }, sub) ?? "", /trained/);
  assert.equal(codexBlocked({ db: w.db, cfg: priv }, api), null, "the API's terms don't train");
  const checked = withCatalog({ privacy: { noTraining: true }, connections: { "codex/subscription": { checked: true } } });
  assert.equal(codexBlocked({ db: w.db, cfg: checked }, sub), null);
});

test("a spending cap that holds stops Codex on that connection", () => {
  const cfg = withCatalog({ connections: { "codex/api": { budgets: [{ window: "day", usd: 1, action: "hold" }] } } });
  assert.equal(codexBlocked({ db: w.db, cfg }, api), null);
  recordUsage(
    w.db,
    "codex",
    "coder",
    null,
    { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 5 }, model: null, ms: 1 },
    0,
    api,
    null,
  );
  assert.match(codexBlocked({ db: w.db, cfg }, api) ?? "", /codex\/api is held/);
});

/** A fake codex on PATH: signed in with ChatGPT; `exec` keeps its arguments, environment and prompt, and answers with
 *  the events in `reply` (exiting 1 when they end in a failure), as `codex exec --json` does. */
function fakeCodex(reply: string[]): { argv: () => string[]; env: () => Record<string, string>; ran: () => boolean; restore: () => void } {
  const bin = join(w.dir, "fakebin");
  const out = join(w.dir, "codex-out");
  mkdirSync(bin, { recursive: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "reply.jsonl"), `${reply.join("\n")}\n`);
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
if [ "$1" = login ]; then echo "Logged in using ChatGPT"; exit 0; fi
for a in "$@"; do printf '%s\\n' "$a"; done > '${out}/argv'
env > '${out}/env'
cat > '${out}/prompt'
cat '${out}/reply.jsonl'
if grep -q '"turn.failed"' '${out}/reply.jsonl'; then exit 1; fi
`,
  );
  chmodSync(join(bin, "codex"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  return {
    argv: () => readFileSync(join(out, "argv"), "utf8").split("\n").slice(0, -1),
    env: () =>
      Object.fromEntries(
        readFileSync(join(out, "env"), "utf8")
          .split("\n")
          .filter((l) => l.includes("="))
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      ),
    ran: () => existsSync(join(out, "argv")),
    restore: () => {
      process.env.PATH = path;
      rmSync(out, { recursive: true, force: true });
    },
  };
}
const FINDING = '{"findings":[{"file":"a.ts","line":1,"kind":"correctness","severity":"important","summary":"x","failure_scenario":"y"}]}';
const answered = (text: string) => [
  '{"type":"thread.started","thread_id":"t1"}',
  '{"type":"turn.started"}',
  `{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":${JSON.stringify(text)}}}`,
  '{"type":"turn.completed","usage":{"input_tokens":1200,"cached_input_tokens":200,"output_tokens":80}}',
];
const log = consoleLogger("test", "off");

test("a blocked Codex never starts; an allowed one runs through the adapter, read-only and hooked, recorded under its connection", () => {
  const codex = fakeCodex(answered(FINDING));
  try {
    const off = { db: w.db, home: w.home, cfg: withCatalog({ harnesses: { codex: { enabled: false } } }), log };
    assert.equal(codexReview(off, w.clone, "Review this."), null);
    assert.equal(codex.ran(), false, "switched off: Codex never ran, so nothing was sent");

    const t = createTicket(w.db, "human:me", { title: "a change to review" });
    assert.equal(codexReview({ db: w.db, home: w.home, cfg: w.cfg, log }, w.clone, "The diff (base to head): …", t)?.length, 1);
    const argv = codex.argv();
    const s = argv.join(" ");
    // Like every one-shot agent (runRole): the adapter's headless command, so the person's ~/.codex config (their MCP
    // servers, web search, model provider) isn't read and every tool call goes through Radar's hook.
    assert.deepEqual(argv.slice(0, 2), ["exec", "--json"]);
    assert.ok(argv.includes("--ignore-user-config"), "your ~/.codex/config.toml isn't read");
    assert.match(
      s,
      /hooks\.PreToolUse=\[\{matcher="\.\*",hooks=\[\{type="command",command="[^"]* hook pre-tool --harness codex/,
      "the policy sees its tool calls",
    );
    assert.deepEqual(argv.slice(argv.indexOf("-s"), argv.indexOf("-s") + 2), ["-s", "read-only"]);
    assert.ok(argv.includes('web_search="disabled"') && argv.includes('model_provider="openai"'));
    assert.ok(!argv.includes("-o"), "its answer comes from its event stream, not a file of its own");
    const env = codex.env();
    assert.equal(env.RADAR_ROLE, "code-reviewer", "the hook applies the code-reviewer's policy");
    assert.equal(env.RADAR_TICKET, t.id);
    assert.equal(env.RADAR_HOME, w.home.root);
    assert.equal(env.CODEX_API_KEY ?? "", "", "on the ChatGPT plan no key is passed");
    assert.equal(env.OPENAI_API_KEY ?? "", "");
    assert.match(
      readFileSync(join(w.dir, "codex-out", "prompt"), "utf8"),
      /The diff \(base to head\)/,
      "the same input the configured reviewer gets",
    );
    const row = w.db.prepare("SELECT harness, role, connection, input, output, ticket FROM usage WHERE harness = 'codex'").get() as Record<
      string,
      unknown
    >;
    assert.deepEqual(
      { ...row },
      { harness: "codex", role: "code-reviewer", connection: "codex/subscription", input: 1000, output: 80, ticket: t.id },
      "its tokens, from its own report",
    );
  } finally {
    codex.restore();
  }
});

test("Codex on a key: the vault's key (the legacy OPEN_AI_API_KEY too) in that one process only, as codex/api", () => {
  const codex = fakeCodex(answered('{"findings":[]}'));
  try {
    setOption(w.db, "human:me", codexService, "auth", "key");
    setSecret(w, "human:me", LEGACY_CODEX_KEY, "cmd:printf sk-legacy-test-0000");
    assert.deepEqual(codexReview({ db: w.db, home: w.home, cfg: w.cfg, log }, w.clone, "Review this."), []);
    const env = codex.env();
    assert.equal(env.CODEX_API_KEY, "sk-legacy-test-0000", "codex exec reads CODEX_API_KEY");
    assert.equal(env.OPENAI_API_KEY ?? "", "", "a key your shell exports is withheld");
    assert.equal(process.env.CODEX_API_KEY, undefined, "never in Radar's own environment");
    const row = w.db.prepare("SELECT connection FROM usage WHERE harness = 'codex'").get() as { connection: string };
    assert.equal(row.connection, "codex/api");
  } finally {
    codex.restore();
  }
});

test("Codex out of its usage: the gate goes on without it, and its connection is held like any agent's", () => {
  const limit = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 9:41 PM.";
  const codex = fakeCodex([
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"turn.started"}',
    `{"type":"error","message":${JSON.stringify(limit)}}`,
    `{"type":"turn.failed","error":{"message":${JSON.stringify(limit)}}}`,
  ]);
  try {
    const c = { db: w.db, home: w.home, cfg: w.cfg, log };
    assert.equal(codexBlocked(c, sub), null);
    assert.equal(codexReview(c, w.clone, "Review this."), null, "the configured reviewer reviews alone");
    const exit = w.db.prepare("SELECT ticket, payload FROM events WHERE kind = 'agent_exit'").get() as {
      ticket: string | null;
      payload: string;
    };
    assert.equal(exit.ticket, null, "not the ticket's: it costs no attempt and counts against no run");
    assert.deepEqual(
      [JSON.parse(exit.payload).account, JSON.parse(exit.payload).role],
      ["codex/subscription", "code-reviewer"],
      "recorded as runRole records a one-shot's stop",
    );
    assert.match(
      codexBlocked(c, sub) ?? "",
      /codex\/subscription is held \(You've hit your usage limit/,
      "held, so the next review (and workers on it) wait",
    );
    assert.equal(codexBlocked(c, api), null, "the other connection isn't");
  } finally {
    codex.restore();
  }
});

test("a failure that isn't the agent being down holds nothing; a turn that recovered from one reviews", () => {
  const codex = fakeCodex([
    '{"type":"turn.started"}',
    '{"type":"error","message":"Reconnecting... 1/5 (stream disconnected before completion)"}',
    ...answered(FINDING).slice(2),
  ]);
  try {
    const c = { db: w.db, home: w.home, cfg: w.cfg, log };
    assert.equal(codexReview(c, w.clone, "Review this.")?.length, 1, "a retry that recovered isn't a failure");
    writeFileSync(
      join(w.dir, "codex-out", "reply.jsonl"),
      '{"type":"turn.started"}\n{"type":"turn.failed","error":{"message":"stream disconnected before completion"}}\n',
    );
    assert.equal(codexReview(c, w.clone, "Review this."), null);
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'agent_exit'").get()?.n, 0);
  } finally {
    codex.restore();
  }
});

test("the gate's Codex key is the same vault name the codex/api connection uses", () => {
  assert.equal(CODEX_KEY, "OPENAI_API_KEY");
});

/** A fake claude on PATH: answers `text` and records each run's --model. */
function fakeClaude(text: string): { models: () => string[] } {
  const bin = join(w.dir, "fakebin");
  const log = join(w.dir, "claude-models");
  mkdirSync(bin, { recursive: true });
  const reply = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nprev=\nfor a in "$@"; do if [ "$prev" = --model ]; then printf '%s\\n' "$a" >> '${log}'; fi; prev="$a"; done\ncat >/dev/null\nprintf '%s\\n' '${reply.replace(/'/g, "'\\''")}'\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { models: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) };
}

const SPEND_CAP = "You hit your spend cap set in your workspace. Increase your spend cap to continue.";
const capped = () => fakeCodex(['{"type":"turn.started"}', `{"type":"turn.failed","error":{"message":${JSON.stringify(SPEND_CAP)}}}`]);
const review = (routes: string[]) =>
  reviewTwice({ db: w.db, home: w.home, cfg: { ...w.cfg, routes: { "code-reviewer": routes } }, log }, w.clone, "Review this.");

test("the first two routes that can run review; a failed or held one gives its place to the next model", () => {
  const codex = capped();
  const claude = fakeClaude(FINDING);
  try {
    const list = [
      "claude/subscription/sonnet",
      "codex/subscription/gpt-5",
      "claude/subscription/sonnet@high",
      "claude/subscription/opus",
      "claude/subscription/haiku",
    ];
    const out = review(list);
    assert.deepEqual(
      out.map((r) => r.source),
      ["claude/subscription/sonnet", "claude/subscription/opus"],
      "codex fails, sonnet@high is sonnet's model, opus is next",
    );
    assert.deepEqual(claude.models(), ["sonnet", "opus"]);
    const c = { db: w.db, home: w.home, cfg: w.cfg, log };
    assert.match(codexBlocked(c, sub) ?? "", /codex\/subscription is held \(You hit your spend cap/);
    assert.deepEqual(
      review(list).map((r) => r.source),
      ["claude/subscription/sonnet", "claude/subscription/opus"],
      "a held route doesn't run",
    );
    assert.deepEqual(claude.models(), ["sonnet", "opus", "sonnet", "opus"]);
  } finally {
    codex.restore();
  }
});

test("the Codex service takes a place the routes leave open, unless it's turned off", () => {
  const codex = fakeCodex(answered(FINDING));
  const claude = fakeClaude(FINDING);
  try {
    assert.deepEqual(
      review(["claude/subscription/sonnet", "claude/subscription/sonnet@high"]).map((r) => r.source),
      ["claude/subscription/sonnet", "codex"],
    );
    setOption(w.db, "human:me", codexService, "auth", "off");
    assert.deepEqual(
      review(["claude/subscription/sonnet"]).map((r) => r.source),
      ["claude/subscription/sonnet"],
    );
    assert.deepEqual(claude.models(), ["sonnet", "sonnet"]);
  } finally {
    codex.restore();
  }
});

test("a cap hit mid-review on one connection leaves the model to another connection, and the Codex service still counts", () => {
  // Capped on the ChatGPT plan; on the API key (CODEX_API_KEY in its environment) it reviews.
  const codex = capped();
  const ok = join(w.dir, "codex-out", "ok.jsonl");
  writeFileSync(ok, `${answered(FINDING).join("\n")}\n`);
  const script = join(w.dir, "fakebin", "codex");
  writeFileSync(script, readFileSync(script, "utf8").replace("cat '", `if [ -n "$CODEX_API_KEY" ]; then cat '${ok}'; exit 0; fi\ncat '`));
  const claude = fakeClaude(FINDING);
  try {
    setSecret(w, "human:me", CODEX_KEY, "cmd:printf sk-test-0000");
    assert.deepEqual(
      review(["codex/subscription/gpt-5", "codex/api/gpt-5", "claude/subscription/sonnet"]).map((r) => r.source),
      ["codex/api/gpt-5", "claude/subscription/sonnet"],
      "the subscription's cap isn't the model's: gpt-5 reviews on the API",
    );
    // A Codex model that only failed for its connection being down hasn't reviewed: the Codex service (on the key)
    // takes the open place.
    setOption(w.db, "human:me", codexService, "auth", "key");
    assert.deepEqual(
      review(["codex/subscription/gpt-5", "claude/subscription/sonnet"]).map((r) => r.source),
      ["claude/subscription/sonnet", "codex"],
    );
    assert.deepEqual(claude.models(), ["sonnet", "sonnet"]);
  } finally {
    codex.restore();
  }
});
