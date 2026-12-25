// The services module (src/services/module.ts) through the extension points it fills: what it adds while loaded, and
// that taking it out leaves Radar working with none of it.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { helpText } from "../src/cli/help.ts";
import { MODULES } from "../src/cli/modules.ts";
import { CONDUCTOR_JOBS } from "../src/conductor/jobs.ts";
import { operatingSection } from "../src/context/compile.ts";
import { event } from "../src/data/db.ts";
import { mcpFor } from "../src/harness/mcp.ts";
import { type GuardCtx, TOOL_GUARDS } from "../src/hook/guards.ts";
import { INBOX_SOURCES } from "../src/inbox/inbox.ts";
import { leadEvents, leadNewsKinds } from "../src/lead/wake.ts";
import { loadModules } from "../src/lib/modules.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { linearService } from "../src/services/linear/index.ts";
import { setOption } from "../src/services/service.ts";
import { findRoute } from "../src/ui/routes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  w.cleanup();
  loadModules(MODULES);
});
after(() => loadModules(MODULES));

const ran = (words: string[]) => resolve(commands(), words)?.command.name;
const call = (name: string) => ({ tool: "other" as const, name, input: { title: "x" }, cwd: w.dir });
const gc = (): GuardCtx => ({ db: w.db, cfg: w.cfg, role: loadRole(w.home, "lead"), actor: "agent:lead", ticket: null });
/** The first guard's refusal of a call, or null. */
const refused = (name: string) =>
  TOOL_GUARDS.list()
    .map((g) => g.check?.(call(name), gc()) ?? null)
    .find(Boolean) ?? null;
const denied = (command: string) =>
  !decide({ tool: "bash", name: "Bash", input: { command }, cwd: w.dir }, loadRole(w.home, "coder"), w.home).allow;

test("services loaded: its commands, help, routes, outbox, news, polling and rules are there; read-only Linear refuses a change", () => {
  for (const words of [["connect"], ["mcp", "add"], ["outbox", "send"], ["services", "set"], ["slack"]])
    assert.ok(ran(words), `radar ${words.join(" ")}`);
  assert.match(helpText(commands()), /\nservices\n[\s\S]*radar connect/);
  assert.ok(findRoute("GET", "/api/services"));
  assert.deepEqual(findRoute("POST", "/api/services/linear/check")?.params, ["linear"]);
  assert.ok(INBOX_SOURCES.list().some((s) => s.kind === "outbox"));
  assert.ok(leadNewsKinds().includes("service_news"));
  assert.ok(CONDUCTOR_JOBS.list().some((j) => j.name === "services"));
  assert.ok(denied("radar outbox send ob-1") && denied("radar connect slack") && denied("radar mcp-auth linear"));

  assert.equal(refused("mcp__linear__save_issue"), null, "full access: a change is allowed");
  setOption(w.db, "human:me", linearService, "access", "read");
  assert.match(refused("mcp__linear__save_issue") ?? "", /Linear is set to read-only for agents: save_issue/);
  assert.equal(refused("mcp__linear__get_issue"), null, "reading is still allowed");
  for (const read of ["ListIssues", "GetPullRequestDiff", "SearchEntities", "ReadFile", "RetrieveEntities", "QueryIssueActivity"])
    assert.equal(refused(`mcp__linear__${read}`), null, `${read} reads`);
  for (const read of ["DescribeEntityTypes", "AggregateProjects", "ExtractImages", "ViewImage", "list_issues"])
    assert.equal(refused(`mcp__linear__${read}`), null, `${read} reads`);
  for (const change of ["PostComment", "CreateIssue", "UpdateIssue", "DeleteIssue", "MergePullRequest", "SaveReviewCriterion"])
    assert.match(refused(`mcp__linear__${change}`) ?? "", new RegExp(`read-only for agents: ${change}`), `${change} changes something`);
  for (const change of ["GetawayPlan", "Listen", "SetReminder", "RetryPullRequestCheck", "delete_comment"])
    assert.ok(refused(`mcp__linear__${change}`), `${change} isn't read by the start of its name`);

  event(w.db, "service:linear", "service_news", null, { service: "linear", text: "sent the reply" });
  assert.ok(leadEvents(w.db, 0).items.some((i) => i.text === "linear: sent the reply"));

  const manual = operatingSection(w.home);
  assert.match(manual, /\*\*Connected services\.\*\*/);
  assert.match(manual, /- \*Radar's own rules\*: `radar eval invariants/, "another module's glance line");
  assert.doesNotMatch(manual, /\{\{/, "every placeholder filled");
});

test("services taken out: Radar runs without them, connects to nothing, and polices nothing of theirs", () => {
  loadModules(MODULES.filter((m) => m.id !== "services"));
  for (const words of [["connect"], ["outbox"], ["services"], ["slack"]]) assert.equal(ran(words), undefined, `radar ${words.join(" ")}`);
  assert.doesNotMatch(helpText(commands()), /radar connect/);
  assert.equal(findRoute("GET", "/api/services"), null);
  assert.ok(!INBOX_SOURCES.list().length);
  assert.ok(!leadNewsKinds().includes("service_news"));
  assert.ok(!CONDUCTOR_JOBS.list().some((j) => j.name === "services"));
  // No service gives a server; the tools module still gives its own (`radar`, Radar's commands as tools).
  assert.deepEqual(
    Object.keys(mcpFor(w, "lead")).filter((n) => n !== "radar"),
    [],
  );
  assert.deepEqual(
    TOOL_GUARDS.list().filter((g) => g.by === "services"),
    [],
  );
  assert.ok(!denied("radar outbox send ob-1"), "no rule for a command that isn't there");

  event(w.db, "service:linear", "service_news", null, { service: "linear", text: "sent the reply" });
  assert.deepEqual(leadEvents(w.db, 0).items, []);

  const manual = operatingSection(w.home);
  assert.doesNotMatch(manual, /Connected services|radar connect/, "the lead isn't told about what isn't there");
  assert.doesNotMatch(manual, /\{\{/);
});
