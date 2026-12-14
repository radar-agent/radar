import assert from "node:assert/strict";
import { test } from "node:test";
import type { Forge } from "../src/forge/forge.ts";
import { ForgeRouter } from "../src/forge/router.ts";
import { unwrapProse } from "../src/lib/prose.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { world } from "./helpers.ts";

test("a line break inside a sentence becomes a space; structure keeps its lines", () => {
  assert.equal(
    unwrapProse("Push with `radar pr push`, answer\nthreads with `radar pr reply`."),
    "Push with `radar pr push`, answer threads with `radar pr reply`.",
  );
  assert.equal(
    unwrapProse("the report shows the total in the\nshop's currency, so readers\nabroad see the wrong number."),
    "the report shows the total in the shop's currency, so readers abroad see the wrong number.",
  );
  assert.equal(unwrapProse("One paragraph.\n\nAnother one."), "One paragraph.\n\nAnother one.", "blank lines stay");
  assert.equal(unwrapProse("First sentence.\nnext line"), "First sentence.\nnext line", "a line ending a sentence keeps its break");
  assert.equal(unwrapProse("Thanks,\nSam"), "Thanks,\nSam", "a sign-off's name starts with a capital");
  assert.equal(unwrapProse("Steps:\n- run the tests\n- push the branch"), "Steps:\n- run the tests\n- push the branch", "list items stay");
  assert.equal(
    unwrapProse("- a long item that wraps\n  onto a second line\n- next"),
    "- a long item that wraps onto a second line\n- next",
    "a list item's own wrap joins it",
  );
  assert.equal(unwrapProse("1. first step, then\n2. second"), "1. first step, then\n2. second", "numbered items stay");
  assert.equal(unwrapProse("## heading in lowercase\nbody text"), "## heading in lowercase\nbody text", "a heading takes nothing");
  assert.equal(unwrapProse("> quoted, line\n> two"), "> quoted, line\n> two", "quotes stay");
  assert.equal(unwrapProse("| a | b |\n| c | d |"), "| a | b |\n| c | d |", "table rows stay");
  const code = "Run this:\n```\nconst a = b,\n  c = d;\nfoo(a,\nbar)\n```\nthen check it";
  assert.equal(unwrapProse(code), code, "code blocks keep every line");
  assert.equal(
    unwrapProse("text before\n    indented code, here\n    more code"),
    "text before\n    indented code, here\n    more code",
    "indented code stays",
  );
  assert.equal(unwrapProse("a\r\nb"), "a b", "CRLF counts as a break");
  const shown = "title             Fix the date format\ntype              task\nstatus            todo";
  assert.equal(unwrapProse(shown), shown, "columns lined up with spaces (pasted output) stay");
  const listed = "rd-abc123 | Fix the date format\nrd-def456 | Show the total";
  assert.equal(unwrapProse(listed), listed, "rows split by | stay");
  assert.equal(unwrapProse("const a = 1;\nlet b = 2;"), "const a = 1;\nlet b = 2;", "a line ending in ; (unfenced code) keeps its break");
  assert.equal(unwrapProse("no breaks at all"), "no breaks at all");
});

test("a ticket's brief and handoff are stored one line per paragraph, whoever wrote them", () => {
  const w = world();
  try {
    const t = createTicket(w.db, "agent:lead", {
      title: "Fix the date",
      brief: "The page shows dates in UTC, while the\nsettings use local time.\n\n- keep this\n- and this",
    });
    assert.equal(
      getTicket(w.db, t.id)?.brief,
      "The page shows dates in UTC, while the settings use local time.\n\n- keep this\n- and this",
    );
  } finally {
    w.cleanup();
  }
});

test("a PR's body, a comment, a reply and a review reach the forge one line per paragraph", () => {
  const sent: string[] = [];
  const fake = {
    kind: "github",
    host: "github.com",
    reply: (_: string, b: string) => sent.push(b),
    comment: (_: string, b: string) => sent.push(b),
    review: (_: string, r: { body: string; comments: { body: string }[] }) => {
      sent.push(r.body, ...r.comments.map((c) => c.body));
      return "R1";
    },
    editPr: (_: string, o: { body?: string }) => sent.push(o.body ?? ""),
    openPr: (o: { body: string }) => {
      sent.push(o.body);
      return { id: "PR_1", number: 1, url: "https://example.test/pr/1" };
    },
  } as unknown as Forge;
  const r = new ForgeRouter(
    () => [],
    () => fake,
    fake,
  );
  const wrapped = "This change converts the time zone, so\nreaders see the right date.";
  const one = "This change converts the time zone, so readers see the right date.";
  r.reply("TH_1", wrapped);
  r.comment("PR_1", wrapped);
  r.review("PR_1", { event: "COMMENT", body: wrapped, comments: [{ path: "a.ts", line: 3, body: wrapped }] });
  r.editPr("PR_1", { body: wrapped });
  r.openPr({ repositoryId: "R_1", base: "main", head: "radar/x", title: "t", body: wrapped, draft: false });
  assert.deepEqual(sent, [one, one, one, one, one, one]);
});
