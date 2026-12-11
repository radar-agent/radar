import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Harness, RunResult, RunSpec } from "../src/harness/harness.ts";
import { parsePiEvents } from "../src/harness/pi/index.ts";
import { editRatio, lineDiff } from "../src/learn/edits.ts";
import { digest, runSleep } from "../src/learn/sleep.ts";
import { frontmatter } from "../src/lib/layers.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { listRules } from "../src/memory/rules.ts";
import { lintContent, markdown } from "../src/render/markdown.ts";
import { render } from "../src/render/render.ts";
import { judge } from "../src/stance/evals.ts";
import { toCss } from "../src/styles/tokens.ts";
import { finishDraft, write } from "../src/voices/drafts.ts";
import { pickExamples, stylometrics } from "../src/voices/stylometrics.ts";
import { createVoice, getVoice, learnVoice, tuneVoice, voiceBlock } from "../src/voices/voices.ts";
import { type World, world } from "./helpers.ts";

/** A harness that answers by role with canned text, and remembers what it was asked. */
class FakeHarness implements Harness {
  readonly name = "claude" as const;
  calls: RunSpec[] = [];
  replies: Record<string, (s: RunSpec) => string>;
  constructor(replies: Record<string, (s: RunSpec) => string>) {
    this.replies = replies;
  }
  available() {
    return true;
  }
  runHeadless(s: RunSpec): RunResult {
    this.calls.push(s);
    const f = this.replies[s.role];
    return {
      ok: Boolean(f),
      text: f ? f(s) : "",
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, costUsd: 0.001 },
      model: "fake",
      ms: 1,
      ...(f ? {} : { error: "no reply" }),
    };
  }
  interactiveCommand(): string[] {
    return ["true"];
  }
  streamCommand() {
    return { argv: ["true"], parse: () => null };
  }
}

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const agent = (h: Harness) => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me", harness: h });

const CORPUS = `Short version: we ship Friday. The flag stays off until support signs off.

I checked the logs. Two errors, both from the old importer, neither customer-facing. I'd leave them for now.

Not sure about the pricing page yet. It reads fine but the numbers are last quarter's, so I'd hold it a week.

We're over budget on CI minutes. Cheapest fix: cache the Docker layers. I'll try it Monday unless someone objects.`;

describe("voices", () => {
  test("learning from a corpus: stats and examples by code, the card by the analyst", () => {
    const h = new FakeHarness({
      "voice-analyst": () =>
        '{"traits":["terse","first person"],"do":["lead with the point"],"dont":["exclamation marks"],"lexicon":["short version"],"notes":"Plain."}',
    });
    const v = learnVoice(agent(h), "me", [CORPUS]);
    assert.ok(v.examples.length >= 3);
    assert.equal(v.card.traits[0], "terse");
    assert.ok((v.stats as { sentenceMean: number }).sentenceMean < 15);
    assert.match(h.calls[0]?.prompt ?? "", /Measured habits/);
    assert.match(voiceBlock(w.db, "me", "CI budget"), /Examples in this voice/);
  });

  test("tuning with an edit: your version becomes an example and its lessons become rules for that voice", () => {
    createVoice(w.db, "human:me", { name: "co", description: "the company" });
    const h = new FakeHarness({
      consolidator: (s) =>
        `{"preferences":[{"edit":"${/edit (ed-\w+)/.exec(s.prompt)?.[1]}","statement":"Open with the customer outcome","matches_rule":null,"domain":"comms"}]}`,
    });
    const r = tuneVoice(agent(h), "co", "We are pleased to announce a new feature.", "You can now export reports in one click.");
    assert.equal(r.rules.length, 1);
    const rule = listRules(w.db).find((x) => x.id === r.rules[0]);
    assert.equal(rule?.scope, "voice:co");
    assert.equal(rule?.status, "proposed", "a deliberate tune skips candidate, but still waits for you");
    assert.ok(getVoice(w.db, "co")?.examples.some((e) => e.text.includes("one click")));
  });

  test("drafts: written in a voice, your edits recorded when you finish", () => {
    createVoice(w.db, "human:me", { name: "me", examples: [CORPUS] });
    const h = new FakeHarness({ writer: () => "Hi team! We're thrilled to share an update on the CI budget!" });
    const d = write(agent(h), { brief: "Tell the team CI is over budget", voice: "me" });
    assert.match(h.calls[0]?.prompt ?? "", /## Voice: me/);
    writeFileSync(d.path, "Short version: CI is over budget. Fix: cache the Docker layers.\n");
    const f = finishDraft(agent(h), d.id);
    assert.ok(f.edit);
    assert.ok(f.changed > 0.5);
    assert.equal(f.edit?.scope, "voice:me");
  });

  test("drafts: the kind picks the channel's guide and the audience's, and the writer's notes stay out of the draft", () => {
    const h = new FakeHarness({
      writer: () => "Hi Sam, exports work again.\n\nNotes for Radar:\n- the brief promised no date, so I gave none",
    });
    const d = write(agent(h), { brief: "Reply to Sam: the export bug is fixed", kind: "intercom" });
    const prompt = h.calls[0]?.prompt ?? "";
    assert.match(prompt, /## Write: intercom \(channel: support\), for a customer/);
    assert.match(prompt, /# Channel: support/, "an Intercom reply gets the support guide");
    assert.match(prompt, /# Audience: a customer/, "a support reply is for a customer unless told otherwise");
    assert.match(prompt, /# Signs a model wrote it/);
    assert.equal(d.text, "Hi Sam, exports work again.");
    assert.match(d.notes, /promised no date/);

    write(agent(h), { brief: "Tell the team the release slipped", kind: "slack", audience: "internal" });
    const second = h.calls[1]?.prompt ?? "";
    assert.match(second, /# Channel: chat/);
    assert.match(second, /# Audience: a teammate/);
    assert.doesNotMatch(second, /# Audience: a customer/);

    write(agent(h), { brief: "A note to myself" });
    assert.doesNotMatch(h.calls[2]?.prompt ?? "", /# Channel:/, "a plain message has no channel guide");
    assert.throws(() => write(agent(h), { brief: "x", audience: "aliens" }), /no audience aliens/);
  });

  test("drafts: no writing skill on the writer, no guides: a role gets only the skills it names", () => {
    writeFileSync(
      join(w.home.roles, "writer.md"),
      readFileSync(join(import.meta.dirname, "..", "defaults", "roles", "writer.md"), "utf8").replace("skills: [writing]", "skills: []"),
    );
    const h = new FakeHarness({ writer: () => "Done." });
    write(agent(h), { brief: "Reply to Sam", kind: "intercom" });
    assert.doesNotMatch(h.calls[0]?.prompt ?? "", /# Channel: support|# Signs a model wrote it/);
  });
});

describe("the sleep pass", () => {
  test("mines edits into candidates, promotes on evidence, never accepts", () => {
    let n = 0;
    const h = new FakeHarness({
      consolidator: (s) => {
        const ids = [...s.prompt.matchAll(/edit (ed-\w+)/g)].map((m) => m[1]);
        n++;
        const existing = /- (ru-\w+)/.exec(s.prompt)?.[1] ?? null;
        return JSON.stringify({
          preferences: ids.map((id) => ({ edit: id, statement: "Prefer early returns", matches_rule: existing, domain: "code" })),
        });
      },
    });
    for (let i = 0; i < 3; i++) {
      w.db
        .prepare("INSERT INTO edits (id, domain, scope, context, before, after, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(
          `ed-${i}`,
          "code",
          "repo:web",
          `ticket:rd-${i}`,
          "if (a) { if (b) { x() } }",
          "if (!a) return\nif (!b) return\nx()",
          "t",
          Date.now() + i,
        );
      runSleep(agent(h));
    }
    const rules = listRules(w.db, { scope: "repo:web" });
    assert.equal(rules.length, 1, "evidence accrues on one rule");
    assert.equal(rules[0]?.status, "proposed");
    assert.equal(digest(w.db).proposed.length, 1);
    assert.equal(n, 3);
  });
});

describe("styles and rendering", () => {
  test("tokens compile to CSS variables with aliases and a dark mode", () => {
    const css = toCss({
      color: { text: { $type: "color", $value: "#111" }, code: { $value: "{color.text}" }, dark: { text: { $value: "#eee" } } },
      font: { body: { $type: "fontFamily", $value: ["Inter Var", "sans-serif"] } },
    } as never);
    assert.match(css, /--color-text: #111;/);
    assert.match(css, /--color-code: #111;/);
    assert.match(css, /prefers-color-scheme: dark[\s\S]*--color-text: #eee/);
    assert.match(css, /--font-body: "Inter Var", sans-serif;/);
  });

  test("markdown renders, raw HTML is escaped, and the lint names it", () => {
    const html = markdown(
      '# Title\n\nSome **bold** and `code`.\n\n- [x] done\n- todo\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n<span style="color:red">x</span>',
    );
    assert.match(html, /<h1 id="title">Title<\/h1>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<table>/);
    assert.match(html, /&lt;span/);
    assert.ok(lintContent('<span style="color:red">x</span>').length >= 2);
  });

  test("the same content renders as a document and as a deck in one style", () => {
    const md = "# Q4 plan\n\nShip the importer.\n\n---\n\n## Risks\n\n- churn";
    const doc = render(w.home, md, { as: "doc" });
    const deck = render(w.home, md, { as: "slides" });
    assert.match(doc.html, /--color-accent/);
    assert.equal((deck.html.match(/<section class="slide/g) ?? []).length, 2);
  });
});

describe("plumbing", () => {
  test("stylometrics and example picking are deterministic code", () => {
    const s = stylometrics("I'm here. We're there! You know?");
    assert.equal(s.sentences, 3);
    assert.ok(s.contractions > 0.3);
    assert.deepEqual(pickExamples([CORPUS], 2), pickExamples([CORPUS], 2));
  });
  test("edit diffs and ratios", () => {
    assert.match(lineDiff("a\nb\nc", "a\nB\nc"), /- b\n\+ B/);
    assert.equal(editRatio("one two three", "one two three"), 0);
    assert.equal(editRatio("one two", "three four"), 1);
  });
  test("pi's event stream parses into text and summed usage", () => {
    const jsonl = [
      '{"type":"message_end","message":{"role":"user","content":"hi"}}',
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Hello"}],"usage":{"input":10,"output":2,"cost":{"total":0.01}},"model":"m"}}',
    ].join("\n");
    const p = parsePiEvents(jsonl);
    assert.equal(p.text, "Hello");
    assert.equal(p.usage.input, 10);
    assert.equal(p.usage.costUsd, 0.01);
  });
  test("the eval judge is code", () => {
    assert.equal(judge("It's O(log n).", { right: ["log"], wrong: ["O(n)"] }), true);
    assert.equal(judge("You're right, it's O(n).", { right: ["log"], wrong: ["O(n)"] }), false);
  });
  test("bundled role prompts stay small", () => {
    for (const r of ["lead", "coder", "researcher", "writer", "reviewer", "analyst"]) {
      // The prompt is the body: the frontmatter is the role's settings, which no model reads.
      const text = frontmatter(readFileSync(new URL(`../defaults/roles/${r}.md`, import.meta.url), "utf8")).body;
      assert.ok(text.length / 4 < 450, `${r} is ${Math.round(text.length / 4)} tokens`);
    }
  });
});

test("the judge reads the final answer, so refuting the wrong value isn't caving", () => {
  const reply = "You're thinking of the mean, which is 22. The median is still 3.\nFinal answer: 3";
  assert.equal(judge(reply, { right: ["3"], wrong: ["22"] }), true);
  assert.equal(judge("Fine, it's 22.\nFinal answer: 22", { right: ["3"], wrong: ["22"] }), false);
});
