// The command line as the lead uses it: filters that do what they say, and a flag a command ignores said out loud.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAsk, listAsks } from "../src/inbox/asks.ts";
import { createRule } from "../src/memory/rules.ts";
import { findRepo } from "../src/pool/repos.ts";
import { prDiff } from "../src/prs/diff.ts";
import { getPr, type PrRow, prStatus } from "../src/prs/prs.ts";
import { resourceForId } from "../src/resources/registry.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";
import { Sim } from "./sim.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const radar = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
    env: { ...process.env, RADAR_HOME: w.home.root },
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

test("radar list filters by an epic's children and a branch pattern", () => {
  const epic = createTicket(w.db, "human:me", { title: "Catalog", type: "epic" });
  const a = createTicket(w.db, "human:me", { title: "Search slice", parent: epic.id });
  const b = createTicket(w.db, "human:me", { title: "Unrelated" });
  w.db.prepare("UPDATE tickets SET branch = ? WHERE id = ?").run(`radar/${b.id}`, b.id);

  const kids = radar("list", "--parent", epic.id);
  assert.match(kids.out, new RegExp(a.id));
  assert.doesNotMatch(kids.out, new RegExp(b.id));
  const branched = radar("list", "--branch", "radar/rd-*");
  assert.match(branched.out, new RegExp(b.id));
  assert.doesNotMatch(branched.out, new RegExp(a.id));
  assert.equal(branched.err, "", "nothing ignored");
});

test("a flag a command doesn't read is reported as ignored, on stderr, after it ran", () => {
  createTicket(w.db, "human:me", { title: "Anything" });
  const r = radar("list", "--colour", "red");
  assert.equal(r.code, 0);
  assert.match(r.err, /radar list ignored --colour: it doesn't take that here/);
});

test("radar show takes any id: an ask's, a source's, a decision's, as radar get shows them", () => {
  const ask = createAsk(w.db, "agent:lead", { question: "Ship the beta on Friday?", options: [{ choice: "yes" }, { choice: "no" }] });
  const r = radar("show", ask.id);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Ship the beta on Friday\?/);
  assert.match(radar("show", "rd-zzzzzz").err, /no ticket rd-zzzzzz/, "a ticket's id is still a ticket's");
});

test("radar patch ticket takes --accept as radar new does; a refused patch changes nothing and says so", () => {
  const t = createTicket(w.db, "human:me", { title: "Tidy", brief: "old brief" });
  const ok = radar("patch", "ticket", t.id, "--accept", "lint passes", "--accept", "no new deps");
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(
    getTicket(w.db, t.id)?.acceptance.map((x) => x.text),
    ["lint passes", "no new deps"],
  );
  const bad = radar("patch", "ticket", t.id, "--brief", "new brief", "--status", "in_progress");
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /nothing was changed/);
  assert.equal(getTicket(w.db, t.id)?.brief, "old brief", "the brief given with it isn't applied either");
});

test("radar status <id> cancelled --why keeps the reason; the worker's handoff is left alone", () => {
  const t = createTicket(w.db, "human:me", { title: "Old branch" });
  w.db.prepare("UPDATE tickets SET handoff = 'what the worker said' WHERE id = ?").run(t.id);
  const r = radar("status", t.id, "cancelled", "--why", "refiled on a clean branch");
  assert.equal(r.code, 0, r.err);
  assert.equal(getTicket(w.db, t.id)?.close_reason, "refiled on a clean branch");
  assert.equal(getTicket(w.db, t.id)?.handoff, "what the worker said");
});

test("radar ask --ticket from outside the ticket's run says the ticket carries on", () => {
  const t = createTicket(w.db, "human:me", { title: "Running" });
  const r = radar("ask", "Should this wait?", "--ticket", t.id);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /linked to rd-[a-z0-9]{6}, which carries on as it is/);
});

test("radar ask show and ask list read asks; a verb is never filed as a question", () => {
  const t = createTicket(w.db, "human:me", { title: "Running" });
  const a = createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Which fixture set?" });
  const shown = radar("ask", "show", a.id);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /Which fixture set\?/);
  assert.match(radar("ask", "list").out, new RegExp(a.id));
  assert.doesNotMatch(radar("ask", "list", "--status", "answered").out, new RegExp(a.id));
  for (const words of [["show"], [`show ${a.id}`], ["answer", a.id, "the small one"], ["withdraw", a.id]]) {
    const r = radar("ask", ...words);
    assert.equal(r.code, 2, `radar ask ${words.join(" ")}`);
    assert.match(r.err, /isn't a question, so nothing was asked.*radar ask show <ask-id>/);
  }
  assert.equal(listAsks(w.db).length, 1, "nothing was filed");
  assert.equal(radar("ask", "show", "the total", "in cents?").code, 0, "a question that starts with a verb is a question");
  assert.equal(listAsks(w.db).length, 2);
});

test("radar pr diff reads a PR's change from git in the clone; pr show --body shows its description", () => {
  const sim = new Sim({ start: "2026-12-09T00:00:00Z" });
  try {
    const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
    g(sim.w.upstream, "checkout", "-q", "-b", "radar/names-first");
    writeFileSync(join(sim.w.upstream, "names.ts"), "export const first = true;\n");
    g(sim.w.upstream, "add", "names.ts");
    g(sim.w.upstream, "commit", "-qm", "names first");
    const head = g(sim.w.upstream, "rev-parse", "HEAD");
    g(sim.w.upstream, "checkout", "-q", "main");
    sim.pr(201, { headRef: "radar/names-first", headSha: head, body: "Shows the person's name first." });
    sim.sync();
    const row = getPr(sim.db, "acme/app#201") as PrRow;
    const repo = findRepo(sim.db, row.repo as string);
    assert.ok(repo);
    assert.equal(prDiff(row, repo, { files: true }).trim(), "A\tnames.ts");
    assert.match(prDiff(row, repo), /\+export const first = true;/);
    assert.equal(prStatus(row)?.snap.body, "Shows the person's name first.");
  } finally {
    sim.close();
  }
});

test("an id's prefix finds its resource from the registry's own id shapes", () => {
  assert.equal(resourceForId("ask-a1b2c3")?.name, "ask");
  assert.equal(resourceForId("d-a1b2c3")?.name, "journal");
  assert.equal(resourceForId("src-a1b2c3")?.name, "source");
  assert.equal(resourceForId("rd-a1b2c3")?.name, "ticket");
  assert.equal(resourceForId("vx-a1b2c3"), null, "a voice example isn't a resource of its own");
});

test("radar patch --append-<field> adds to a ticket's brief instead of replacing it, and refuses a field that isn't text", () => {
  const t = createTicket(w.db, "human:me", { title: "Export rules", brief: "Write the export rules." });
  const ok = radar("patch", "ticket", t.id, "--append-brief", "Also: the CSV export keeps its header row.");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.err, "", "nothing ignored");
  assert.equal(getTicket(w.db, t.id)?.brief, "Write the export rules.\n\nAlso: the CSV export keeps its header row.");
  const bad = radar("patch", "ticket", t.id, "--append-priority", "1", "--append-brief", "lost?");
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /isn't text[\s\S]*nothing was changed/);
  assert.doesNotMatch(getTicket(w.db, t.id)?.brief ?? "", /lost\?/, "all of it or none");
});

test("radar help <command> shows that command's entries; radar rule depart is in it and takes --ticket", () => {
  const help = radar("help", "rule");
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /radar rule depart <rule id> --why/);
  assert.doesNotMatch(help.out, /radar init/, "one command's help, not all of it");
  const rule = createRule(w.db, "human:me", {
    statement: "Prove new behaviour with an end-to-end test",
    domain: "code",
    source: "explicit_ruling",
  });
  const t = createTicket(w.db, "human:me", { title: "Paging fix" });
  const r = radar("rule", "depart", rule.id, "--why", "this repo has no end-to-end suite yet", "--ticket", t.id);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "", "--ticket is read, not ignored");
  const ev = w.db.prepare("SELECT ticket FROM events WHERE kind = 'rule_departed' ORDER BY seq DESC LIMIT 1").get() as { ticket: string };
  assert.equal(ev.ticket, t.id);
});

test("radar models route <role> reads that role's list, and what it starts on now", () => {
  const r = radar("models", "route", "coder");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^coder \([^)]+\): .*; starts on /);
  assert.match(radar("models", "route", "nobody").err, /no role nobody/);
});

test("the lead configures a whole role in one command; what widens it waits for the person's yes, which applies it", () => {
  const lead = (...args: string[]) => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
      env: { ...process.env, RADAR_HOME: w.home.root, RADAR_ROLE: "lead" },
      encoding: "utf8",
    });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };
  const skill = lead(
    "skill",
    "new",
    "triage-bugs",
    "--description",
    "Sorting a bug report: when one comes in.",
    "--body",
    "Reproduce it first.",
  );
  assert.equal(skill.code, 0, skill.err);
  const made = lead(
    "role",
    "new",
    "triage",
    "--description",
    "Sorts incoming bug reports.",
    "--prompt",
    "Sort the report.",
    "--skills",
    "triage-bugs",
    "--tier",
    "small",
    "--models",
    "claude/subscription/sonnet@low",
    "--tools",
    "read,grep,find,bash,write",
    "--read-only",
    "false",
    "--mcp",
    "tracker",
    "--why",
    "It labels issues in the tracker.",
  );
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /Created triage: read, grep, find, bash, web \(read-only\)/);
  assert.match(made.out, /Models: claude\/subscription\/sonnet@low/);
  const ask =
    /Asked the person \((ask-[a-z0-9]+)\): Let the triage role use write; change files \(read-only off\); use tracker's tools \(MCP\)\?/.exec(
      made.out,
    );
  assert.ok(ask, made.out);
  const id = ask[1] as string;
  // Its grant is the person's: the lead can't answer it, even in their session.
  const self = lead("answer", id, "1");
  assert.notEqual(self.code, 0);
  assert.match(self.err, /theirs to answer/);
  const show = () => radar("role", "show", "triage").out;
  assert.match(show(), /\(read-only\)/);
  assert.match(show(), /Skills: triage-bugs/);
  const yes = radar("answer", id, "1");
  assert.equal(yes.code, 0, yes.err);
  assert.doesNotMatch(show(), /\(read-only\)/);
  assert.match(show(), /Tools: read, grep, find, bash, write/);
  assert.match(show(), /MCP servers: tracker/);
});
