// What each request's window held, by category (src/usage/categories.ts), and Radar's own session in the ledger
// (src/usage/lead.ts). The transcript is built here in Claude Code 2.1.332's shapes (the fields Radar reads, from a
// read-only look at real transcripts): a prompt snapshot with the system prompt and the tool schemas, the task, the
// repo's CLAUDE.md, a thinking block with the provider's thinking count, a skill's file read, a shell call, a hook's
// news and an answer. It goes through the real fold (foldTranscript), recorder (recordLedger, recordLedgerSince) and
// Insights (insights).
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
// The registry first: Claude Code's adapter module is part of it (importing it alone first trips the import cycle).
import "../src/harness/registry.ts";
import { claudeTranscript } from "../src/harness/claude.ts";
import { foldTranscript, skillOf } from "../src/harness/claude-transcript.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { recordLeadStart } from "../src/lead/sessions.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { anchor, CATEGORIES, type Cats, categorize, splitOutput, sumCats, zeroCats } from "../src/usage/categories.ts";
import { insights, parseInsightScope, topRuns } from "../src/usage/insights.ts";
import { foldLead } from "../src/usage/lead.ts";
import { recordContext, recordLedger, type Tags } from "../src/usage/ledger.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const tags = (o: Partial<Tags> = {}): Tags => ({
  epic: null,
  stream: null,
  repo: "app",
  role: "coder",
  config: "claude/subscription/opus",
  connection: "claude/subscription",
  model: "opus",
  effort: "high",
  machine: "local",
  pr: null,
  kind: "run",
  harness: "claude",
  ...o,
});
const text = (n: number, c = "a") => c.repeat(n);
type Row = Record<
  | "context"
  | "output"
  | "c_system"
  | "c_schemas"
  | "c_injected"
  | "c_skills"
  | "c_user"
  | "c_tools"
  | "c_reasoning"
  | "c_answers"
  | "o_reasoning"
  | "o_calls",
  number
>;
const ts = (s: number) => new Date(Date.parse("2026-12-03T10:00:00.000Z") + s * 1000).toISOString();
const SKILL = "/home/me/.radar/skills/handoff/SKILL.md";

/** A worker's run, three requests: thinking then a skill read; an answer and a shell call; a final answer. */
function transcript(): string[] {
  const usage = (i: number, cr: number, cw: number, out: number, think?: number) => ({
    input_tokens: i,
    cache_read_input_tokens: cr,
    cache_creation_input_tokens: cw,
    output_tokens: out,
    ...(think != null ? { output_tokens_details: { thinking_tokens: think } } : {}),
  });
  const msg = (id: string, at: number, u: object, content: object[]) => ({
    type: "assistant",
    timestamp: ts(at),
    message: { id, model: "claude-opus-5-5", usage: u, content },
  });
  return [
    // The first snapshot doesn't list the tools; the next does (Claude Code lists them when they change).
    {
      type: "attachment",
      timestamp: ts(0),
      attachment: {
        type: "prompt_snapshot",
        systemPrompt: [text(8000, "h"), text(4600, "r")],
        cliPrefix: "You are Claude Code.",
        tools: null,
      },
    },
    { type: "user", timestamp: ts(0), message: { role: "user", content: text(1200, "t") } },
    {
      type: "attachment",
      timestamp: ts(0),
      attachment: { type: "instructions", files: [{ path: "/repo/CLAUDE.md", content: text(2000, "c") }] },
    },
    {
      type: "attachment",
      timestamp: ts(0),
      attachment: {
        type: "prompt_snapshot",
        systemPrompt: [text(8000, "h"), text(4600, "r")],
        cliPrefix: "You are Claude Code.",
        tools: [
          { name: "Read", schema: text(3000, "s") },
          { name: "Bash", schema: text(5000, "s") },
        ],
      },
    },
    { type: "api-request", timestamp: ts(1) },
    msg("msg_1", 3, usage(3, 0, 9000, 120, 40), [{ type: "thinking", thinking: "", signature: text(300, "z") }]),
    msg("msg_1", 4, usage(3, 0, 9000, 120, 40), [{ type: "tool_use", id: "tu_1", name: "Read", input: { file_path: SKILL } }]),
    {
      type: "user",
      timestamp: ts(5),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: text(800, "k") }] },
    },
    { type: "api-request", timestamp: ts(6) },
    msg("msg_2", 8, usage(2, 9000, 900, 80, 0), [{ type: "text", text: text(100, "w") }]),
    msg("msg_2", 9, usage(2, 9000, 900, 80, 0), [
      { type: "tool_use", id: "tu_2", name: "Bash", input: { command: "pnpm test", description: "Run the tests" } },
    ]),
    {
      type: "user",
      timestamp: ts(20),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_2", content: text(2000, "o") }] },
    },
    { type: "attachment", timestamp: ts(20), attachment: { type: "hook_success", hookName: "PostToolUse", content: text(400, "n") } },
    { type: "api-request", timestamp: ts(21) },
    msg("msg_3", 24, usage(2, 9900, 700, 60, 0), [{ type: "text", text: text(220, "f") }]),
    { type: "system", subtype: "turn_duration", timestamp: ts(25) },
  ].map((x) => JSON.stringify(x));
}
const RADAR = [
  { name: "role", tokens: 600 },
  { name: "stance", tokens: 400 },
  { name: "skills", tokens: 150 },
  { name: "task", tokens: 300 },
  { name: "memory", tokens: 200 },
];

function writeTranscript(lines: string[]): string {
  const p = join(w.dir, "t.jsonl");
  writeFileSync(p, `${lines.join("\n")}\n`);
  return p;
}

test("the split is scaled to exactly what the provider reported, the rounding's leftover to the largest", () => {
  const raw: Cats = { ...zeroCats(), system: 1000, tools: 3333, answers: 1, injected: 777 };
  for (const target of [1, 7, 5111, 9_999_999]) {
    const c = anchor(raw, target);
    assert.equal(sumCats(c), target, `sums to ${target}`);
    assert.ok(CATEGORIES.every((k) => c[k] >= 0));
  }
  assert.equal(sumCats(anchor(zeroCats(), 500)), 0, "nothing estimated: no split, rather than a made-up one");
  // The output: reasoning is the provider's count when it gives one; answers and call arguments share the rest.
  assert.deepEqual(splitOutput(120, { reasoning: 40, reasoningExact: true, answers: 0, calls: 30 }), {
    reasoning: 40,
    answers: 0,
    calls: 80,
  });
  assert.deepEqual(splitOutput(100, { reasoning: 10, reasoningExact: false, answers: 30, calls: 10 }), {
    reasoning: 20,
    answers: 60,
    calls: 20,
  });
  assert.deepEqual(splitOutput(0, { reasoning: 5, reasoningExact: true, answers: 5, calls: 5 }), { reasoning: 0, answers: 0, calls: 0 });
  // A skill is loaded by reading its files (or a skill tool); other reads aren't.
  assert.equal(skillOf("Read", { file_path: SKILL }), "handoff");
  assert.equal(skillOf("Bash", { command: "cat ~/.radar/skills/research/notes.md" }), "research");
  assert.equal(skillOf("Skill", { skill: "pdf" }), "pdf");
  assert.equal(skillOf("Bash", { command: "radar skill planning" }), "planning", "loaded through Radar");
  assert.equal(skillOf("Bash", { command: "radar skill stats" }), null);
  assert.equal(skillOf("Read", { file_path: "/repo/src/skills.ts" }), null);
  assert.equal(skillOf("Bash", { command: "grep -r x skills/handoff/" }), null);
});

test("a transcript folds into each request's window by category: thinking, a skill read, tool calls, Radar's sections", () => {
  const l = foldTranscript(writeTranscript(transcript()), "sess-cat");
  assert.ok(l);
  assert.equal(l.requests.length, 3);
  const [r1, r2, r3] = l.requests as [
    NonNullable<typeof l>["requests"][number],
    NonNullable<typeof l>["requests"][number],
    NonNullable<typeof l>["requests"][number],
  ];
  // The first request: the harness's prompt (its snapshot, Radar's appended part inside it), the tools from the snapshot
  // that lists them, the task, the repo's CLAUDE.md.
  assert.ok(r1.est && r1.est.schemas > 2000 && r1.est.system > 3000 && r1.est.user > 300 && r1.est.injected > 500);
  assert.deepEqual([r1.est.tools, r1.est.answers, r1.est.reasoning, r1.est.skills], [0, 0, 0, 0], "nothing said yet");
  assert.deepEqual(r1.gen, {
    reasoning: 40,
    reasoningExact: true,
    answers: 0,
    calls: Math.ceil((JSON.stringify({ file_path: SKILL }).length + 4) / 4),
  });
  // The second carries the first's thinking (its exact count), its call, and the skill file it read.
  assert.equal(r2.est?.reasoning, 40);
  assert.ok((r2.est?.skills ?? 0) >= 200, "the skill file's text is a skill injection, not a tool result");
  assert.ok((r2.est?.tools ?? 0) > 0 && (r2.est?.tools ?? 0) < 50, "only the call's arguments so far");
  // The third: the shell result, the hook's news, the second's answer.
  assert.ok((r3.est?.tools ?? 0) > 500 && (r3.est?.answers ?? 0) > 20 && (r3.est?.injected ?? 0) > (r1.est?.injected ?? 0));
  assert.deepEqual(
    l.tools.map((t) => [t.tool, t.skill ?? null]),
    [
      ["Read", "handoff"],
      ["Bash", null],
    ],
  );
  assert.ok(
    l.requests.every((r) => r.settled),
    "each is followed by more of the transcript",
  );

  // Recorded: every request's categories add up to its window exactly, and Radar's sections are told apart.
  recordContext(w.db, "rd-cat", 1, RADAR, tags(), Date.parse(ts(0)));
  recordLedger(w.db, "rd-cat", 1, l, tags());
  const rows = w.db
    .prepare(
      "SELECT context, output, c_system, c_schemas, c_injected, c_skills, c_user, c_tools, c_reasoning, c_answers, o_reasoning, o_calls FROM requests ORDER BY seq",
    )
    .all() as Row[];
  for (const r of rows)
    assert.equal(
      r.c_system + r.c_schemas + r.c_injected + r.c_skills + r.c_user + r.c_tools + r.c_reasoning + r.c_answers,
      r.context,
      "sums to the window exactly",
    );
  const first = rows[0] as Row;
  assert.ok(
    first.c_injected > first.c_user,
    "Radar's role, stance and memory (and the repo's CLAUDE.md) are injected context; the task is the user's",
  );
  assert.ok(first.c_skills > 0, "the skills section is a skill injection from the first request");
  assert.equal(first.o_reasoning, 40, "reasoning output is the provider's own count");
  assert.equal((rows[1] as Record<string, number>).o_reasoning, 0);
  assert.equal(w.db.prepare("SELECT skill FROM tool_runs WHERE tool = 'Read'").get()?.skill, "handoff");

  // Insights: the categories add up to every token in scope, and the skill and its marker show.
  const d = insights(w.db, parseInsightScope("ticket:rd-cat", "all"));
  assert.equal(
    d.categories.slices.reduce((a, s) => a + s.tokens, 0),
    d.totals.tokens,
    "every token, once",
  );
  assert.equal(d.categories.covered, 1);
  assert.equal(d.categories.split, true, "the snapshot listed the tools: schemas are their own segment");
  assert.equal(d.categories.output.reasoning, 40);
  assert.deepEqual(
    d.rankings.skill.map((s) => [s.key, s.loads, s.runs]),
    [["handoff", 1, 1]],
  );
  assert.deepEqual(d.rankings.skillsSection, { runs: 1, tokens: 150 });
  assert.ok(d.run?.markers.some((m) => m.kind === "skill" && /handoff/.test(m.label)));
  assert.ok(d.run?.requests.every((r) => r.cats && sumCats(r.cats) === r.context));
  assert.deepEqual(d.run?.sections.map((s) => s.key).sort(), ["memory", "role", "skills", "stance", "task"]);
  const role = d.roles.find((r) => r.role === "coder");
  assert.ok(role?.start && sumCats(role.start) === role.startContext, "what the role starts with, by category");
  assert.equal(role?.costliest[0]?.key, "rd-cat#1");
  const t = d.time.slices;
  assert.deepEqual(
    t.map((s) => s.key),
    ["ttft", "reasoning", "answers", "toolArgs", "toolRuns", "overhead"],
  );
  assert.equal(t.find((s) => s.key === "toolRuns")?.ms, 12_000, "the skill read (4s to 5s) and the shell call (9s to 20s)");
  assert.ok((d.time.tps ?? 0) > 0);
});

test("without a snapshot the harness's part is what the first window held beyond the rest, kept as System prompt", () => {
  const est = (o: Partial<Cats>): Cats => ({ ...zeroCats(), ...o });
  const [a, b] = categorize(
    [
      { parentTool: null, context: 20_000, compacted: false, est: est({ user: 1000 }) },
      { parentTool: null, context: 26_000, compacted: false, est: est({ user: 1000, tools: 6000 }) },
    ],
    { system: 3000, skills: 500, firstMessage: 400 },
  );
  assert.ok(a && b);
  assert.deepEqual([a.system, a.injected, a.skills, a.user], [20_000 - 3000 - 500 - 1000, 3400, 500, 600]);
  assert.equal(b.system, a.system, "the harness's part stays the same through the thread");
  assert.equal(sumCats(b), 26_000);
});

// ------------------------------------------------------------------------------------------------- Radar's session
function leadHome() {
  const cfgDir = join(w.dir, "claude-config");
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfgDir };
  const id = "11111111-2222-3333-4444-555555555555";
  const file = claudeTranscript(w.home.root, id, env);
  mkdirSync(join(file, ".."), { recursive: true });
  // `radar lead` starting it, as it does: its note and its starting context (src/lead/sessions.ts).
  recordLeadStart(
    { db: w.db, log: consoleLogger("t", "off") },
    { id, resume: false },
    {
      harness: "claude",
      route: parseRoute("claude/subscription/opus@high"),
      sections: [
        { name: "soul", tokens: 160 },
        { name: "operating", tokens: 1500 },
        { name: "state", tokens: 900 },
      ],
    },
    Date.parse(ts(0)) - 1000,
  );
  return { env, id, file };
}

test("Radar's own session is folded as it goes: settled requests once each, tagged lead, however often it's read", () => {
  const { env, id, file } = leadHome();
  const lines = transcript();
  const now = Date.parse(ts(30));
  // Mid-turn: the last request has no line after it yet, and the file was just written.
  writeFileSync(file, `${lines.slice(0, 14).join("\n")}\n`);
  utimesSync(file, new Date(now - 1000), new Date(now - 1000));
  const a = foldLead({ db: w.db, home: w.home, cfg: w.cfg }, { now, force: true, env });
  assert.deepEqual([a.requests, a.tools], [2, 2], "the third request is still being written: not yet");
  const again = foldLead({ db: w.db, home: w.home, cfg: w.cfg }, { now: now + 5000, force: true, env });
  assert.deepEqual([again.requests, again.tools], [0, 0], "read again: nothing counted twice");
  // The turn ends: the rest of the transcript, then the conductor's next fold adds only the new request.
  appendFileSync(file, `${lines.slice(14).join("\n")}\n`);
  utimesSync(file, new Date(now + 10_000), new Date(now + 10_000));
  const b = foldLead({ db: w.db, home: w.home, cfg: w.cfg }, { now: now + 20_000, force: true, env });
  assert.deepEqual([b.requests, b.tools], [1, 0]);
  assert.deepEqual(
    foldLead({ db: w.db, home: w.home, cfg: w.cfg }, { now: now + 600_000, force: true, env }).requests,
    0,
    "a file unchanged since isn't read again",
  );
  // Throttled when the conductor calls it.
  assert.equal(foldLead({ db: w.db, home: w.home, cfg: w.cfg }, { now: now + 601_000, env }).sessions, 0);

  const rows = w.db
    .prepare("SELECT seq, ticket, role, kind, config, effort, session, context, c_injected FROM requests ORDER BY seq")
    .all() as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((r) => r.seq),
    [1, 2, 3],
    "numbered on, after what was recorded",
  );
  assert.ok(
    rows.every(
      (r) =>
        r.ticket === null &&
        r.role === "lead" &&
        r.kind === "lead" &&
        r.session === id &&
        r.config === "claude/subscription/opus" &&
        r.effort === "high",
    ),
  );
  assert.equal((rows[0] as { context: number }).context, 9003);
  assert.ok(
    Number((rows[0] as { c_injected: number }).c_injected) >= 2000,
    "Radar's soul, operating guide and briefing are injected context",
  );

  const d = insights(w.db, parseInsightScope("role:lead", "all"));
  assert.equal(d.totals.requests, 3);
  assert.deepEqual(
    d.roles.map((r) => [r.role, r.runs]),
    [["lead", 1]],
  );
  assert.equal(d.roles[0]?.costliest[0]?.key, `session:${id}`);
  assert.equal(insights(w.db, parseInsightScope(`session:${id}`, "all")).run?.session, id, "a session of Radar's opens as a run");
  assert.deepEqual(
    topRuns(w.db, parseInsightScope("", "all")).map((r) => [r.key, r.role, r.requests]),
    [[`session:${id}`, "lead", 3]],
  );
});
