// The usage ledger: a recorded Claude Code run with a subagent (test/fixtures/claude-transcript/, real lines from
// Claude Code 2.1.334 on Haiku, trimmed to the fields Radar reads) folded into requests and tool calls, tagged, and read
// back by `radar usage --by`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ClaudeHarness, resultUsage } from "../src/harness/claude/index.ts";
import { foldTranscript } from "../src/harness/claude/transcript.ts";
import { recordUsage } from "../src/harness/index.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { program } from "../src/policy/shell.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createStream } from "../src/tasks/streams.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { contextRows, recordContext, recordLedger, usageTags } from "../src/usage/ledger.ts";
import { formatReport, usageReport } from "../src/usage/report.ts";
import { type World, world } from "./helpers.ts";

const FIX = new URL("./fixtures/claude-transcript/", import.meta.url).pathname;
const SESSION = "85752302-0273-4e5c-92b5-fe0dc90bb6c9";
const fold = () => foldTranscript(join(FIX, "run.jsonl"), SESSION) as NonNullable<ReturnType<typeof foldTranscript>>;

test("a run's transcript folds into its requests, subagents included, adding up to Claude's own total", () => {
  const l = fold();
  // Two requests on the main thread, three in the subagent (one the stream never showed).
  assert.equal(l.requests.length, 5);
  const sum = (k: "input" | "output" | "cacheRead" | "cacheWrite") => l.requests.reduce((n, r) => n + r[k], 0);
  // The result line's modelUsage for this run (stream.jsonl): every request, counted once, final output counts.
  const result = JSON.parse(readFileSync(join(FIX, "stream.jsonl"), "utf8").trim().split("\n").at(-1) as string);
  const total = resultUsage(result.usage, result.modelUsage, result.total_cost_usd);
  assert.deepEqual(
    { input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") },
    { input: total.input, output: total.output, cacheRead: total.cacheRead, cacheWrite: total.cacheWrite },
  );
  assert.deepEqual([total.input, total.output, total.cacheRead, total.cacheWrite], [10, 1259, 84746, 40352]);
  assert.ok(result.usage.input_tokens < total.input, "the result's own usage is the main thread's only: it undercounted");

  assert.deepEqual(
    l.requests.map((r) => r.seq),
    [1, 2, 3, 4, 5],
    "numbered by when each started",
  );
  const sub = l.requests.filter((r) => r.parentTool);
  assert.equal(sub.length, 3);
  assert.ok(
    sub.every((r) => r.parentTool === "toolu_012xYMLEu4d4LLiQhhqewpvG"),
    "a subagent's requests name the call that started it",
  );
  const first = l.requests[0]!;
  assert.equal(first.output, 652, "the final output count, not the stream's first-chunk 6");
  assert.equal(first.tools, 3);
  assert.equal(first.at, Date.parse("2026-12-02T06:28:03.536Z"), "it started at its api-request");
  assert.equal(first.ms, Date.parse("2026-12-02T06:28:06.415Z") - first.at);
  assert.ok(l.requests.every((r) => r.ms != null && r.ms >= 0 && r.ttftMs != null && r.ttftMs <= r.ms));

  assert.deepEqual(
    l.tools.map((t) => `${t.tool}${t.program ? `:${t.program}` : ""}${t.parentTool ? "(sub)" : ""}`).sort(),
    ["Agent", "Bash:wc", "Bash:wc(sub)", "Read", "Read(sub)"].sort(),
  );
  const agent = l.tools.find((t) => t.tool === "Agent")!;
  assert.equal(agent.ms, Date.parse("2026-12-02T06:28:09.673Z") - Date.parse("2026-12-02T06:28:05.795Z"), "the subagent's whole run");
  assert.equal(agent.requestSeq, 1);
  assert.ok(l.tools.every((t) => t.ok === true && t.resultTokens > 0));
});

test("Claude Code's compaction calls, recorded beside its subagents, are in the run's requests", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-compact-"));
  try {
    const session = "00000000-0000-4000-8000-000000000001";
    const line = (o: object) => JSON.stringify({ sessionId: session, ...o });
    const usage = { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 };
    writeFileSync(
      join(dir, `${session}.jsonl`),
      [
        line({ type: "api-request", timestamp: "2026-01-15T10:00:00.000Z" }),
        line({
          type: "assistant",
          timestamp: "2026-01-15T10:00:02.000Z",
          message: { id: "msg_1", model: "claude-opus-5-5", usage, content: [] },
        }),
        line({ type: "user", timestamp: "2026-01-15T10:00:03.000Z", message: { content: "go on" } }),
        "",
      ].join("\n"),
    );
    const calls = join(dir, session, "subagents", "model-calls");
    mkdirSync(calls, { recursive: true });
    const call = (ts: string, attachment: object) => line({ type: "attachment", timestamp: ts, isSidechain: true, attachment });
    writeFileSync(
      join(calls, "calls.jsonl.record"),
      [
        call("2026-01-15T10:07:00.000Z", { type: "model_call", source: "compact", sent: { model: "claude-opus-5-5" } }),
        line({ type: "user", timestamp: "2026-01-15T10:07:00.000Z", isMeta: true, message: { content: "Summarize." } }),
        call("2026-01-15T10:08:30.000Z", {
          type: "model_call",
          source: "compact",
          came: {
            requestId: "req_1",
            usage: { input_tokens: 2000, output_tokens: 12000, cache_read_input_tokens: 350000, cache_creation_input_tokens: 4000 },
          },
        }),
        // Sent, never answered (the run died): nothing to count.
        call("2026-01-15T10:20:00.000Z", { type: "model_call", source: "compact", sent: { model: "claude-opus-5-5" } }),
        "",
      ].join("\n"),
    );
    const l = foldTranscript(join(dir, `${session}.jsonl`), session) as NonNullable<ReturnType<typeof foldTranscript>>;
    assert.equal(l.requests.length, 2);
    const c = l.requests[1]!;
    assert.deepEqual(
      {
        seq: c.seq,
        model: c.model,
        input: c.input,
        output: c.output,
        cacheRead: c.cacheRead,
        cacheWrite: c.cacheWrite,
        parent: c.parentTool,
      },
      { seq: 2, model: "claude-opus-5-5", input: 2000, output: 12000, cacheRead: 350000, cacheWrite: 4000, parent: null },
    );
    assert.equal(c.at, Date.parse("2026-01-15T10:07:00.000Z"), "it started when it was sent");
    assert.equal(c.ms, 90_000);
    assert.notEqual(c.settled, false, "an answered call is settled");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stream says the session and the run's total from every model", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-stream-"));
  try {
    const cmd = new ClaudeHarness(DEFAULT_CONFIG).streamCommand({
      role: "coder",
      system: "",
      prompt: "",
      cwd: dir,
      tools: [],
      tier: "frontier",
      scratchDir: dir,
    });
    const [init, result] = readFileSync(join(FIX, "stream.jsonl"), "utf8").trim().split("\n");
    assert.equal(cmd.parse(init as string)?.session, SESSION);
    const end = cmd.parse(result as string);
    assert.deepEqual([end?.usage?.input, end?.usage?.output], [10, 1259]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a shell call's program is the first one it runs", () => {
  assert.equal(program("wc -l notes.txt"), "wc");
  assert.equal(program("cd apps/web && pnpm test --run"), "pnpm");
  assert.equal(program("FOO=1 timeout 60 /usr/bin/git status"), "git");
  assert.equal(program("sudo docker compose up -d"), "docker");
  assert.equal(program('git commit -m "run pnpm later"'), "git");
  assert.equal(program("cd /tmp"), null);
});

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

function running() {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  createStream(w.db, "human:me", 3, "ui", { match: { repos: ["clone"] } });
  const t = createTicket(w.db, "human:me", { title: "One action sheet", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, 60_000);
  w.db
    .prepare(
      "INSERT INTO workers (ticket, epoch, cwd, started_at, machine, route) VALUES (?, ?, '', 0, 'local', 'claude/subscription/opus@high')",
    )
    .run(t.id, epoch);
  return { id: t.id, epoch };
}

test("rows carry their tags as they were, a run is recorded once, and --by reads them", () => {
  const { id, epoch } = running();
  const tags = usageTags(w.db, id, epoch);
  assert.deepEqual(
    {
      stream: tags.stream,
      repo: tags.repo,
      role: tags.role,
      config: tags.config,
      connection: tags.connection,
      model: tags.model,
      effort: tags.effort,
      machine: tags.machine,
      kind: tags.kind,
    },
    {
      stream: "ui",
      repo: "clone",
      role: "coder",
      config: "claude/subscription/opus",
      connection: "claude/subscription",
      model: "opus",
      effort: "high",
      machine: "local",
      kind: "run",
    },
  );
  assert.equal(usageTags(w.db, id, epoch, { role: "verifier" }).kind, "gate");
  assert.equal(usageTags(w.db, null, null, { role: "writer" }).kind, "oneshot");

  assert.deepEqual(recordLedger(w.db, id, epoch, fold(), tags), { requests: 5, tools: 5 });
  assert.deepEqual(recordLedger(w.db, id, epoch, fold(), tags), { requests: 0, tools: 0 }, "the same session isn't counted twice");
  recordContext(
    w.db,
    id,
    epoch,
    contextRows({
      sections: [
        { name: "role", tokens: 900 },
        { name: "rules", tokens: 400 },
        { name: "memory", tokens: 0 },
      ],
      rules: ["r1", "r2"],
    }),
    tags,
  );

  const byStream = usageReport(w.db, "stream", { since: 0 });
  assert.equal(byStream.kind, "requests");
  if (byStream.kind !== "requests") return;
  assert.deepEqual(
    byStream.rows.map((r) => [r.key, r.requests, r.tokens, r.runs]),
    [["ui", 5, 10 + 1259 + 84746 + 40352, 1]],
  );
  assert.ok(byStream.rows[0]!.toolMs > 0 && byStream.rows[0]!.modelMs > 0);

  const byProgram = usageReport(w.db, "program", { since: 0 });
  assert.deepEqual(byProgram.rows.map((r) => [r.key, "calls" in r ? r.calls : 0]).sort(), [
    ["(none)", 3],
    ["wc", 2],
  ]);
  const bySection = usageReport(w.db, "section", { since: 0 });
  assert.deepEqual(
    bySection.rows.map((r) => [r.key, "avgItems" in r ? r.avgItems : null]),
    [
      ["role", null],
      ["rules", 2],
    ],
    "an empty section isn't kept",
  );
  assert.equal(usageReport(w.db, "role", { since: 0, stream: "general" }).rows.length, 0, "General is the rows with no stream");
  // Fresh tokens (input + cache writes + output) first, cache reads apart.
  assert.match(formatReport(usageReport(w.db, "run", { since: 0 })), new RegExp(`${id}#${epoch}\\s+42k\\s+85k`));
});

test("invariant usage-complete: a Claude run's tokens must be in the ledger", () => {
  const { id, epoch } = running();
  const l = fold();
  const run = {
    usage: { input: 10, output: 1259, cacheRead: 84746, cacheWrite: 40352, costUsd: 0.0078 },
    model: "claude-haiku-5-5",
    ms: 7000,
    session: SESSION,
  };
  recordUsage(w.db, "claude", "coder", id, run, 1000);
  assert.match(
    checkInvariants(w.db, 0, ["usage-complete"])
      .map((v) => v.what)
      .join("\n"),
    /the ledger has 0 of the run's 126367 tokens/,
    "nothing folded: caught",
  );
  recordLedger(w.db, id, epoch, l, usageTags(w.db, id, epoch));
  assert.deepEqual(checkInvariants(w.db, 0, ["usage-complete"]), []);
  recordUsage(w.db, "claude", "coder", id, { ...run, session: undefined }, 1000);
  recordUsage(
    w.db,
    "claude",
    "coder",
    id,
    { ...run, usage: { ...run.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, session: "quick-death" },
    1000,
  );
  assert.deepEqual(
    checkInvariants(w.db, 0, ["usage-complete"]),
    [],
    "runs from before the ledger, and runs that spent nothing, aren't held to it",
  );
});

test("every run reaches the ledger: a run with no report is one summary row, a report replaces it, older runs are caught up", async () => {
  const { catchUpSummaries } = await import("../src/usage/ledger.ts");
  const { insert: insertUsage } = await import("../src/data/tables/usage.ts");
  const { id, epoch } = running();
  const totals = { input: 5000, output: 400, cacheRead: 20_000, cacheWrite: 0, costUsd: 0.01 };
  // pi names no session and keeps no report: one summary row, keyed by its usage row, with every tag.
  recordUsage(w.db, "pi", "coder", id, { usage: totals, model: "deepseek-v4.1-flash", ms: 60_000 }, 1000, null, null, { epoch });
  const rows = () =>
    w.db
      .prepare(
        "SELECT session, grain, harness, role, kind, ticket, epoch, usage_id, input + cache_read + cache_write + output AS t FROM requests",
      )
      .all() as Record<string, unknown>[];
  assert.deepEqual(
    rows().map((r) => [r.grain, r.harness, r.role, r.kind, r.ticket, r.epoch, r.t, String(r.session).startsWith("usage:")]),
    [["summary", "pi", "coder", "run", id, epoch, 25_400, true]],
  );
  // A Claude run whose transcript was read only after its usage was recorded: the report takes the summary's place.
  recordUsage(w.db, "claude", "coder", id, { usage: totals, model: "claude-haiku-5-5", ms: 7000, session: SESSION }, 1000, null, null, {
    epoch,
  });
  assert.equal(rows().filter((r) => r.session === SESSION && r.grain === "summary").length, 1);
  recordLedger(w.db, id, epoch, fold(), usageTags(w.db, id, epoch, { harness: "claude" }));
  assert.deepEqual(
    [
      ...new Set(
        rows()
          .filter((r) => r.session === SESSION)
          .map((r) => r.grain),
      ),
    ],
    ["request"],
    "the transcript replaced it",
  );
  // A run with only its usage row: the catch-up adds it, once.
  insertUsage(w.db, {
    at: Date.UTC(2026, 10, 20),
    harness: "codex",
    role: "code-reviewer",
    ticket: id,
    model: null,
    input: 900,
    output: 100,
    cache_read: 0,
    cache_write: 0,
    cost_usd: 0,
  });
  assert.equal(catchUpSummaries(w.db), 1);
  assert.equal(catchUpSummaries(w.db), 0, "idempotent");
  const old = rows().find((r) => r.harness === "codex");
  assert.deepEqual([old?.role, old?.kind, old?.t], ["code-reviewer", "gate", 1000], "a reviewer's run is the gate's, with its own role");
});
