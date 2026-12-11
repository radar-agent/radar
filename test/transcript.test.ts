import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { banner } from "../src/conductor/worker.ts";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import { Transcript, wrap } from "../src/harness/transcript.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

const plain = (s: string | null) => (s ?? "").replace(/\x1b\][^\x07]*\x07/g, "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

test("a step reads as its purpose, with the command dimmed under it and the outcome after", () => {
  const tx = new Transcript({ cwd: "/pool/slot-1", width: () => 100 });
  const step = plain(tx.tool("Bash", { command: "cd /pool/slot-1/app && git rebase origin/main", description: "Rebase onto main" }, "t1"));
  assert.match(step, /▸ Rebase onto main\n\s+\$ cd app && git rebase origin\/main/);
  assert.match(
    plain(tx.result("t1", "Rebasing (1/2)\nSuccessfully rebased and updated refs/heads/x.")),
    /✓ Successfully rebased.*\(2 lines\)/,
  );
  // A command that exits 0 through a pipe can still have failed: the line that says so is the one shown.
  tx.tool("Bash", { command: "pnpm turbo lint | tail" }, "t2");
  assert.match(plain(tx.result("t2", "• Packages in scope\nx No package found with name 'api' in workspace")), /! x No package found/);
  // A commit subject that merely mentions failing isn't a failure.
  tx.tool("Bash", { command: "git log" }, "t3");
  assert.match(plain(tx.result("t3", "abc test: make assertions able to fail")), /✓ abc/);
  tx.tool("Bash", { command: "git push" }, "t4");
  assert.match(plain(tx.result("t4", [{ type: "text", text: "Refused: pushing is Radar's job" }], true)), /✗ Refused/);
  // Reads and edits say everything in their own line; their results stay quiet.
  assert.match(plain(tx.tool("Edit", { file_path: "/pool/slot-1/a.ts", old_string: "a\nb", new_string: "c" }, "t5")), /Edit a\.ts \+1 −2/);
  assert.equal(tx.result("t5", "ok"), null);
  assert.match(
    plain(tx.say("Rebased cleanly. Now **verifying** with `pnpm check`.")),
    /^\n● Rebased cleanly\. Now verifying with pnpm check\.$/,
  );
  assert.match(
    plain(
      tx.plan([
        { content: "Rebase", status: "completed" },
        { content: "Test", activeForm: "Testing", status: "in_progress" },
      ]),
    ),
    /✓ Rebase\n\s+▶ Testing/,
  );
});

test("wrap hangs a list item's continuation under its text", () => {
  const out = wrap("- one two three four five six", 24, "  ");
  assert.deepEqual(out, ["  - one two three four", "    five six"]);
});

test("Claude Code's event stream renders through the transcript, results included", () => {
  const s = new ClaudeHarness(DEFAULT_CONFIG).streamCommand({
    role: "coder",
    label: "rd-1",
    system: "",
    prompt: "",
    cwd: "/c",
    tools: [],
    tier: "small",
    scratchDir: w.dir,
  });
  const call = s.parse(
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Checking the tests." },
          { type: "tool_use", id: "u1", name: "Bash", input: { command: "pnpm test", description: "Run the tests" } },
        ],
      },
    }),
  );
  assert.match(plain(call?.print ?? ""), /● Checking the tests\.[\s\S]*▸ Run the tests/);
  const res = s.parse(
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", content: "2 failed\n10 passed" }] } }),
  );
  assert.match(plain(res?.print ?? ""), /! 2 failed/);
  const end = s.parse(JSON.stringify({ type: "result", result: "done", total_cost_usd: 0.5, usage: {} }));
  assert.match(plain(end?.print ?? ""), /finished after 1 steps .*\$0\.50/);
});

test("a worker's tab opens with what the ticket is for", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "human:me", {
    title: "Fix the flaky login test",
    repo: "clone",
    brief: "The login test fails one run in five.",
    acceptance: ["passes 20 runs in a row"],
  });
  const out = plain(banner(w.db, t, "coder", "/pool/slot-1", 80));
  assert.match(out, /rd-\w+ {2}Fix the flaky login test/);
  assert.match(out, /coder · clone/);
  assert.match(out, /The login test fails one run in five\./);
  assert.match(out, /Done when\n\s+○ passes 20 runs in a row/);
});
