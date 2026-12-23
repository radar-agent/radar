// The review gate's reviewers are the first two models in the code-reviewer's routes that can run, each started like
// every other agent: only on a configuration the person's switches allow, never past the privacy switch, a hold or a
// spending cap, or a model held for its own limit. Codex reviews when it's in that list, as any harness does.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import { recordUsage, routeBlocked } from "../src/harness/index.ts";
import type { Route } from "../src/harness/routes.ts";
import type { Config } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { reviewTwice } from "../src/review/gate.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const sub: Route = { harness: "codex", connection: "subscription", model: null, effort: null };
const api: Route = { harness: "codex", connection: "api", model: null, effort: null };
const withCatalog = (catalog: Config["catalog"]): Config => ({ ...w.cfg, catalog });

test("a Codex reviewer runs only on a configuration the person's switches allow", () => {
  assert.equal(routeBlocked({ db: w.db, cfg: w.cfg }, sub), null, "on by default, like any installed harness");
  assert.match(
    routeBlocked({ db: w.db, cfg: withCatalog({ harnesses: { codex: { enabled: false } } }) }, sub) ?? "",
    /Codex is switched off/,
  );
  const connOff = withCatalog({ connections: { "codex/subscription": { enabled: false } } });
  assert.match(routeBlocked({ db: w.db, cfg: connOff }, sub) ?? "", /codex\/subscription is switched off/);
  assert.equal(routeBlocked({ db: w.db, cfg: connOff }, api), null, "the other connection is still allowed");
});

test("the privacy switch stops a Codex reviewer on a ChatGPT plan that may train, until the person checks it", () => {
  const priv = withCatalog({ privacy: { noTraining: true } });
  assert.match(routeBlocked({ db: w.db, cfg: priv }, sub) ?? "", /trained/);
  assert.equal(routeBlocked({ db: w.db, cfg: priv }, api), null, "the API's terms don't train");
  const checked = withCatalog({ privacy: { noTraining: true }, connections: { "codex/subscription": { checked: true } } });
  assert.equal(routeBlocked({ db: w.db, cfg: checked }, sub), null);
});

test("a spending cap that holds stops a Codex reviewer on that connection", () => {
  const cfg = withCatalog({ connections: { "codex/api": { budgets: [{ window: "day", usd: 1, action: "hold" }] } } });
  assert.equal(routeBlocked({ db: w.db, cfg }, api), null);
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
  assert.match(routeBlocked({ db: w.db, cfg }, api) ?? "", /codex\/api is held/);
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
    assert.match(routeBlocked(c, sub) ?? "", /codex\/subscription is held \(You hit your spend cap/);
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

test("the claim is extended as each reviewer starts, a replacement for one that failed included", () => {
  const codex = capped();
  fakeClaude(FINDING);
  try {
    let starts = 0;
    const cfg = {
      ...w.cfg,
      routes: { "code-reviewer": ["codex/subscription/gpt-5", "claude/subscription/sonnet", "claude/subscription/opus"] },
    };
    const out = reviewTwice({ db: w.db, home: w.home, cfg, log }, w.clone, "Review this.", null, undefined, () => starts++);
    assert.equal(out.length, 2, "codex failed; sonnet and opus reviewed");
    assert.equal(starts, 3, "three reviews started, so three extensions: two reviewers' worth wouldn't outlast them");
  } finally {
    codex.restore();
  }
});

test("a cap hit mid-review on one connection leaves the model to another connection, ", () => {
  // Capped on the ChatGPT plan; on the API key (CODEX_API_KEY in its environment) it reviews.
  const codex = capped();
  const ok = join(w.dir, "codex-out", "ok.jsonl");
  writeFileSync(ok, `${answered(FINDING).join("\n")}\n`);
  const script = join(w.dir, "fakebin", "codex");
  writeFileSync(script, readFileSync(script, "utf8").replace("cat '", `if [ -n "$CODEX_API_KEY" ]; then cat '${ok}'; exit 0; fi\ncat '`));
  const claude = fakeClaude(FINDING);
  try {
    setSecret(w, "human:me", "OPENAI_API_KEY", "cmd:printf sk-test-0000");
    assert.deepEqual(
      review(["codex/subscription/gpt-5", "codex/api/gpt-5", "claude/subscription/sonnet"]).map((r) => r.source),
      ["codex/api/gpt-5", "claude/subscription/sonnet"],
      "the subscription's cap isn't the model's: gpt-5 reviews on the API",
    );
    assert.deepEqual(claude.models(), ["sonnet"]);
  } finally {
    codex.restore();
  }
});

test("a second reviewer comes from the reviewer's own routes, skipping a model held for its own limit while the connection's other models review", () => {
  // The fake codex's helper puts the fake bin first on PATH, so the fake claude beside it is the one that runs.
  const codex = capped();
  const claude = fakeClaude(FINDING);
  try {
    event(w.db, "agent:code-reviewer", "agent_exit", null, {
      code: 1,
      ms: 6_000,
      usd: 0,
      quick: false,
      why: "You've reached the usage limit for this model. Switch to another model to keep going.",
      account: "claude/subscription",
      route: "claude/subscription/opus@high",
    });
    assert.deepEqual(
      review(["claude/subscription/opus@high", "claude/subscription/sonnet", "claude/subscription/haiku"]).map((r) => r.source),
      ["claude/subscription/sonnet", "claude/subscription/haiku"],
      "opus is held; the same connection's other models in the list review",
    );
    assert.deepEqual(
      review(["claude/subscription/opus", "claude/subscription/sonnet"]).map((r) => r.source),
      ["claude/subscription/sonnet"],
      "a model outside the list never stands in: sonnet reviews alone",
    );
    assert.deepEqual(claude.models(), ["sonnet", "haiku", "sonnet"]);
    assert.equal(codex.ran(), false, "codex isn't in the list");
  } finally {
    codex.restore();
  }
});

test("a reviewer's sentence with a brace after its JSON is still its review; an answer without findings isn't one", () => {
  // The reply a reviewer gave: its JSON, a blank line, then prose with a brace in it.
  const codex = fakeCodex(answered('{"findings": []}\n\nI checked every `{ … }` block; none of them change behaviour.'));
  const claude = fakeClaude('{"verdict": "pass"}');
  try {
    const out = review(["codex/subscription/gpt-5", "claude/subscription/sonnet", "claude/subscription/opus"]);
    assert.deepEqual(
      out.map((r) => [r.source, r.findings.length]),
      [["codex/subscription/gpt-5", 0]],
      "Codex reviewed and found nothing; neither Claude answer is a review, so no second review stands in as clean",
    );
    assert.deepEqual(claude.models(), ["sonnet", "opus"], "each unusable answer gave its place to the next model");
  } finally {
    codex.restore();
  }
});
