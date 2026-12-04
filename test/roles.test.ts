import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { situation } from "../src/context/situation.ts";
import { decide } from "../src/policy/policy.ts";
import { createRole, listRoleInfo, removeRole, restoreRole, roleHistory, roleInfo, setRole } from "../src/roles/edit.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const PERSON = "cli";
const LEAD = "agent:lead";

describe("roles", () => {
  test("every built-in role has a description and a kind, and no use_for line; workers come first", () => {
    const all = listRoleInfo(w.home);
    for (const r of all) {
      assert.ok(r.description.trim(), `${r.name} has a description`);
      assert.doesNotMatch(readFileSync(r.path, "utf8"), /^use_for:/m, `${r.name}: what it's for is in its description`);
    }
    const kinds = all.map((r) => r.kind);
    assert.deepEqual(
      kinds,
      [...kinds].sort((a, b) => (a === b ? 0 : a === "worker" ? -1 : 1)),
    );
    assert.deepEqual(
      all
        .filter((r) => r.kind === "worker")
        .map((r) => r.name)
        .sort(),
      ["analyst", "coder", "researcher", "reviewer", "writer"],
    );
    assert.equal(roleInfo(w.home, "lead").kind, "system");
  });

  test("a new role starts read-only with the research tools, and needs a description", () => {
    assert.throws(() => createRole(w.db, w.home, PERSON, "triage", { description: " " }), /needs a description/);
    assert.throws(() => createRole(w.db, w.home, PERSON, "Bad Name", { description: "x" }), /lowercase/);
    assert.throws(() => createRole(w.db, w.home, PERSON, "coder", { description: "x" }), /already a role/);
    const r = createRole(w.db, w.home, LEAD, "triage", { description: "Sorts bugs" });
    assert.equal(r.readOnly, true);
    assert.equal(r.kind, "worker");
    assert.ok(!r.tools.includes("write") && !r.tools.includes("edit"));
    assert.equal(r.layer, "home");
    assert.equal(r.builtIn, false);
  });

  test("a copy takes the role's tools but never what makes a role Radar itself", () => {
    const r = createRole(w.db, w.home, PERSON, "my-lead", { from: "lead", description: "x" });
    assert.equal(r.persona, false);
    assert.deepEqual(r.configures, []);
    assert.equal(r.kind, "worker");
    assert.equal(r.body, loadRole(w.home, "lead").body);
  });

  test("changing a built-in role writes your copy; removing it puts Radar's back", () => {
    const before = loadRole(w.home, "researcher");
    const r = setRole(w.db, w.home, LEAD, "researcher", { tier: "small", skills: ["handoff"] });
    assert.equal(r.tier, "small");
    assert.equal(r.layer, "home");
    assert.equal(r.body, before.body, "the prompt is kept");
    assert.deepEqual(r.tools, before.tools, "and so are the tools");
    assert.throws(() => setRole(w.db, w.home, PERSON, "lead", { kind: "worker" }), /kind stays/);
    assert.match(removeRole(w.db, w.home, PERSON, "researcher"), /back to Radar's/);
    assert.equal(roleInfo(w.home, "researcher").tier, before.tier);
  });

  test("what a role may do is the person's: an agent can't change tools or read-only, even by undoing", () => {
    assert.throws(() => setRole(w.db, w.home, LEAD, "researcher", { tools: ["read", "write", "bash"] }), /only by the person/);
    assert.throws(() => setRole(w.db, w.home, LEAD, "researcher", { read_only: false }), /only by the person/);
    assert.throws(() => createRole(w.db, w.home, LEAD, "rw", { description: "x", read_only: false }), /only by the person/);
    // The person widens it; the lead can't take that back (nor put back a wider one) on its own.
    setRole(w.db, w.home, PERSON, "researcher", { read_only: false });
    const [change] = roleHistory(w.db, "researcher");
    assert.throws(() => restoreRole(w.db, w.home, LEAD, change?.seq ?? 0), /tools or read-only/);
    // Changes that leave tools alone the lead may undo.
    setRole(w.db, w.home, LEAD, "researcher", { tier: "small" });
    const [tierChange] = roleHistory(w.db, "researcher");
    assert.match(restoreRole(w.db, w.home, LEAD, tierChange?.seq ?? 0), /back to what it was/);
    assert.equal(roleInfo(w.home, "researcher").tier, "frontier");
    assert.equal(roleInfo(w.home, "researcher").readOnly, false, "the person's change stays");
  });

  test("a change that wouldn't load is never written, and bad values are refused", () => {
    assert.throws(() => setRole(w.db, w.home, PERSON, "coder", { tools: ["teleport" as "read"] }), /unknown tool/);
    assert.throws(() => setRole(w.db, w.home, PERSON, "coder", { budget: 5 }), /1000 to 60000/);
    assert.throws(() => setRole(w.db, w.home, PERSON, "coder", { prompt: "  " }), /needs a prompt/);
    assert.equal(existsSync(join(w.home.roles, "coder.md")), false, "no copy left behind");
    assert.equal(roleHistory(w.db).length, 0);
  });

  test("every change is in the history, and undo restores the text it replaced", () => {
    createRole(w.db, w.home, PERSON, "triage", { description: "Sorts bugs" });
    setRole(w.db, w.home, PERSON, "triage", { prompt: "Be brief." });
    const h = roleHistory(w.db, "triage");
    assert.deepEqual(
      h.map((x) => x.what),
      ["changed prompt", "created"],
    );
    restoreRole(w.db, w.home, PERSON, h[0]?.seq ?? 0);
    assert.notEqual(roleInfo(w.home, "triage").body, "Be brief.");
    // Undoing the creation removes the role.
    restoreRole(w.db, w.home, PERSON, h[1]?.seq ?? 0);
    assert.equal(
      listRoleInfo(w.home).some((r) => r.name === "triage"),
      false,
    );
  });

  test("a role of yours that open tickets name can't be removed", () => {
    createRole(w.db, w.home, PERSON, "triage", { description: "Sorts bugs" });
    createTicket(w.db, PERSON, { title: "Look at bug 12", role: "triage" });
    assert.throws(() => removeRole(w.db, w.home, PERSON, "triage"), /open tickets use triage/);
  });

  test("the lead's briefing lists the roles it can give tickets, with each one's description", () => {
    createRole(w.db, w.home, PERSON, "triage", { description: "Sorts bug reports that need a first read. Read-only." });
    const s = situation(w);
    assert.match(s, /Roles for tickets/);
    assert.match(s, /triage \(the person's\): Sorts bug reports that need a first read\. Read-only\./);
    assert.match(s, /researcher: /);
    assert.doesNotMatch(s, /- ingester: /, "Radar's own roles aren't offered");
  });

  test("the lead may change roles; workers may not, and no agent may set tools from the shell", () => {
    const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/tmp/slot" });
    const lead = loadRole(w.home, "lead");
    const coder = loadRole(w.home, "coder");
    assert.equal(decide(bash(`radar role set researcher --tier small`), lead, w.home).allow, true);
    assert.equal(decide(bash(`radar role new triage --description "x"`), lead, w.home).allow, true);
    assert.equal(decide(bash(`radar role list`), coder, w.home).allow, true, "reading is anyone's");
    assert.equal(decide(bash(`radar role set coder --prompt "x"`), coder, w.home).allow, false);
    assert.equal(decide(bash(`radar role set researcher --tools read,write,bash`), lead, w.home).allow, false);
    assert.equal(decide(bash(`radar role set researcher --read-only false`), lead, w.home).allow, false);
  });

  test("the role file keeps its keys in order and stays readable", () => {
    setRole(w.db, w.home, PERSON, "writer", { description: "Writes things" });
    const text = readFileSync(join(w.home.roles, "writer.md"), "utf8");
    assert.match(text, /^---\ndescription: Writes things\nkind: /);
  });

  test("a role file from before description and use_for were one field reads as one, and is written as one", () => {
    const file = (name: string) => join(w.home.roles, `${name}.md`);
    setRole(w.db, w.home, PERSON, "researcher", { tier: "small" });
    const old = readFileSync(file("researcher"), "utf8").replace(
      /^description: .*$/m,
      "description: Answers questions.\nuse_for: Questions about the code.",
    );
    writeFileSync(file("researcher"), old);
    assert.equal(roleInfo(w.home, "researcher").description, "Answers questions. Questions about the code.");
    setRole(w.db, w.home, PERSON, "researcher", { budget: 9000 });
    const text = readFileSync(file("researcher"), "utf8");
    assert.match(text, /^description: Answers questions\. Questions about the code\.$/m);
    assert.doesNotMatch(text, /use_for/);
    setRole(w.db, w.home, PERSON, "researcher", { description: "Answers questions about the code, with sources." });
    assert.equal(roleInfo(w.home, "researcher").description, "Answers questions about the code, with sources.");
  });
});
