// Workflows' events and plugins' nodes (docs/plans/workflow-language.md, phase 2): Radar's log read into the inbox as
// typed events, once each; a trigger's filter checked against its type's fields; a wait that gets an event that came
// before it was reached, by its run's own values, and one event waking one wait of a run; a service's message as a
// sensitive event; and a plugin's command node run outside Radar, ending by the outcome it names.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { event } from "../src/data/db.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as inbox from "../src/flows/data/wf-inbox.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { syncInbox } from "../src/flows/events.ts";
import { advanceAll, startRun } from "../src/flows/run.ts";
import { checkDoc, saveWorkflow } from "../src/flows/store.ts";
import { fireTriggers } from "../src/flows/triggers.ts";
import { loadModules } from "../src/lib/modules.ts";
import { type Doc, FORMAT, type Node } from "../src/lib/workflow-doc.ts";
import { addSource } from "../src/memory/sources.ts";
import { readNodeSources } from "../src/nodes/types.ts";
import { pluginsDir } from "../src/plugins/plugins.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
loadModules(MODULES);
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});

const fresh = () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  return sim;
};
const ctx = (s: Sim) => ({ db: s.db, home: s.w.home, wc: s.wc });
const save = (s: Sim, name: string, doc: Doc) => saveWorkflow(s.db, s.w.home, ME, name, doc, { why: "for the test" });
const doc = (nodes: Record<string, Node>, ends: Record<string, string[]>, extra: Partial<Doc> = {}): Doc => ({
  radar: FORMAT,
  title: "A test workflow",
  nodes: { start: { type: "core/start@1" }, ...nodes },
  ends,
  ...extra,
});
const run = (s: Sim, id: string) => runs.get(s.db, id) as runs.RunRow;
const waitingOn = (s: Sim, id: string) => execs.runningOf(s.db, id).map((e) => e.node);
const handBack = (s: Sim, id: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff: "done" });
};

test("typed events: the log is read into the inbox once each; a trigger's filter reads the type's fields, checked on save", () => {
  const s = fresh();
  const reports = doc(
    {
      "on-report": {
        type: "core/event@1",
        params: { event: "radar.ticket.created", where: "'report' in event.data.labels", title: "Report: {event.data.title}" },
      },
      read: {
        type: "core/agent@1",
        params: { title: "Read {on-report.event.data.title}", repo: null },
        after: ["on-report.fired", "start.fired"],
      },
    },
    { read: ["read.done", "read.cancelled"] },
  );
  save(s, "reports", reports);
  assert.deepEqual(fireTriggers(ctx(s)), [], "the first pass only notes where the inbox is");
  createTicket(s.db, ME, { title: "checkout breaks", labels: ["report"] });
  createTicket(s.db, ME, { title: "tidy the readme", labels: ["chore"] });
  const started = fireTriggers(ctx(s));
  assert.equal(started.length, 1);
  assert.equal(run(s, started[0] as string).title, "Report: checkout breaks");
  assert.deepEqual(fireTriggers(ctx(s)), [], "an event starts one run");
  assert.equal(syncInbox(s.db), 0, "the log is read in once");
  const kept = inbox.recent(s.db, "radar.ticket.created");
  assert.ok(kept.length >= 2);
  assert.equal(kept.find((r) => r.data.title === "checkout breaks")?.source, "radar");

  const wrong = structuredClone(reports);
  (wrong.nodes["on-report"] as Node).params = { event: "radar.ticket.created", where: "event.data.severity == 'high'", title: "x" };
  const ps = checkDoc(s.db, s.w.home, "reports", wrong);
  assert.ok(
    ps.some(
      (p) => p.path === "nodes.on-report.params.where" && /has no data.severity: its fields are ticket, title, labels/.test(p.message),
    ),
    JSON.stringify(ps),
  );
  (wrong.nodes["on-report"] as Node).params = { event: "radar.ticket.made", title: "x" };
  const named = checkDoc(s.db, s.w.home, "reports", wrong).find((p) => p.code === "event");
  assert.match(named?.message ?? "", /there's no event type radar.ticket.made/);
  assert.match(named?.fix ?? "", /radar.ticket.created/);
});

test("a wait gets an event that came after its run started, matched by the run's own values; each event wakes one wait", () => {
  const s = fresh();
  const released = (version: string) =>
    event(s.db, "agent:lead", "flow_signal", null, { signal: "released", flow: "ship", run: "wr-x", data: { version } });
  save(
    s,
    "announce",
    doc(
      {
        build: { type: "core/agent@1", params: { title: "Build {input.version}", repo: null }, after: ["start.fired"] },
        first: {
          type: "core/wait@1",
          params: { event: "radar.flow.signal", where: "event.data.signal == 'released' and event.data.data.version == input.version" },
          after: ["build.done"],
        },
        second: {
          type: "core/wait@1",
          params: { event: "radar.flow.signal", where: "event.data.signal == 'released' and event.data.data.version == input.version" },
          after: ["first.arrived"],
        },
      },
      { out: ["second.arrived"], dropped: ["build.cancelled"] },
      { inputs: { version: { type: "text" } } },
    ),
  );
  syncInbox(s.db);
  const r = startRun(ctx(s), ME, "announce", { title: "1.2", input: { version: "1.2" } });
  const ticket = String(execs.runningOf(s.db, r.id).find((e) => e.node === "build")?.job.ticket);
  released("1.1");
  released("1.2");
  handBack(s, ticket);
  advanceAll(ctx(s));
  assert.deepEqual(waitingOn(s, r.id), ["second"], "the 1.2 release came before the wait was reached, and still counts");
  const first = execs.ofRun(s.db, r.id).find((e) => e.node === "first");
  assert.equal((first?.outputs.event as { data: { data: { version: string } } } | undefined)?.data.data.version, "1.2");
  advanceAll(ctx(s));
  assert.deepEqual(waitingOn(s, r.id), ["second"], "the event that woke the first wait doesn't wake the second");
  released("1.2");
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).ended_by, "out");
});

test("a service's message is a sensitive typed event: a trigger's run of it forgets it after its retention", () => {
  const s = fresh();
  save(
    s,
    "support",
    doc(
      {
        "on-message": {
          type: "core/event@1",
          params: { event: "service.inbound", where: "event.data.service == 'intercom'", title: "Customer in {event.data.where}" },
        },
        answer: {
          type: "core/agent@1",
          params: { title: "Answer: {on-message.event.data.text}", repo: null },
          after: ["on-message.fired", "start.fired"],
        },
      },
      { answered: ["answer.done", "answer.cancelled"] },
    ),
  );
  fireTriggers(ctx(s));
  addSource(s.db, s.w.home, "service:intercom", {
    kind: "conversation",
    title: "intercom: customer c-1 in a conversation",
    text: "my export is empty",
    meta: {
      service: "intercom",
      key: "conv-9:part-3",
      from: "c-1",
      fromName: "customer c-1",
      person: false,
      where: "Intercom conversation conv-9",
      private: true,
      conversation: "conv-9",
    },
  });
  const [id] = fireTriggers(ctx(s));
  assert.ok(id, "the conversation started a run");
  assert.equal(run(s, id as string).title, "Customer in Intercom conversation conv-9");
  handBack(s, String(execs.runningOf(s.db, id as string).find((e) => e.node === "answer")?.job.ticket));
  advanceAll(ctx(s));
  const r = run(s, id as string);
  assert.equal(r.ended_by, "answered");
  assert.ok((r.forget_at ?? 0) > (r.ended_at ?? 0), "a run that read a customer's words forgets them after its retention");
  const e = inbox.recent(s.db, "service.inbound")[0];
  assert.equal(e?.data.text, "my export is empty");
  assert.deepEqual(e?.data.meta, { conversation: "conv-9" });
});

test("a plugin's command node runs outside Radar with its params and inputs on stdin, and ends by the outcome it names", async () => {
  const s = fresh();
  const root = join(pluginsDir(s.w.home), "orders");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "orders",
      metadata: {
        radar: {
          nodes: [
            {
              name: "look-up",
              title: "Look up an order",
              summary: "Reads an order's total from the shop",
              use: "When a workflow needs an order's total",
              run: "look-up",
              timeout: "5m",
              params: { type: "object", properties: { region: { type: "string" } }, required: ["region"], additionalProperties: false },
              inputs: [{ name: "order", type: "text", about: "the order's id", required: true }],
              outputs: [{ name: "total", type: "number", about: "its total" }],
              outcomes: [
                { name: "found", about: "the order is there" },
                { name: "missing", about: "there's no such order" },
              ],
            },
            {
              name: "refund",
              title: "Refund an order",
              summary: "Decides and drafts a refund",
              use: "A customer asks for money back",
              role: "refunder",
            },
          ],
        },
      },
    }),
  );
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", "refunder.md"), "---\ndescription: decides refunds, for the tests\n---\nDecide the refund.\n");
  writeFileSync(
    join(root, "bin", "look-up"),
    `#!/bin/sh\nread -r line\ncase "$line" in *'"order":"A1"'*'"region":"eu"'*|*'"region":"eu"'*'"order":"A1"'*) echo '{"outcome":"found","outputs":{"total":42}}' ;; *) echo '{"outcome":"missing"}' ;; esac\n`,
    { mode: 0o755 },
  );
  readNodeSources(s.w.home, { fresh: true });
  const flow = (params: Record<string, unknown>) =>
    doc(
      { look: { type: "orders/look-up@1", params, inputs: { order: { from: "input.order" } }, after: ["start.fired"] } },
      { found: ["look.found"], missing: ["look.missing"], failed: ["look.failed", "look.timed-out"] },
      { inputs: { order: { type: "text" } } },
    );
  assert.ok(
    checkDoc(s.db, s.w.home, "totals", flow({})).some((p) => p.path.startsWith("nodes.look.params") && p.level === "error"),
    "its params are checked against the plugin's schema",
  );
  save(s, "totals", flow({ region: "eu" }));
  const r = startRun(ctx(s), ME, "totals", { title: "A1", input: { order: "A1" } });
  for (let i = 0; i < 60 && run(s, r.id).status === "running"; i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    advanceAll(ctx(s));
  }
  assert.equal(run(s, r.id).ended_by, "found");
  assert.deepEqual(execs.ofRun(s.db, r.id).find((e) => e.node === "look")?.outputs, { total: 42 });

  save(
    s,
    "refunds",
    doc(
      { refund: { type: "orders/refund@1", params: { title: "Refund {run.title}", repo: null }, after: ["start.fired"] } },
      { done: ["refund.done", "refund.cancelled"] },
    ),
  );
  const rr = startRun(ctx(s), ME, "refunds", { title: "A1" });
  const t = String(execs.runningOf(s.db, rr.id).find((e) => e.node === "refund")?.job.ticket);
  assert.equal(s.get(t).role, "orders:refunder", "a role node is an agent's ticket with the plugin's role");
  const fixed = checkDoc(
    s.db,
    s.w.home,
    "refunds",
    doc({ refund: { type: "orders/refund@1", params: { title: "x", role: "lead" }, after: ["start.fired"] } }, { done: ["refund.done"] }),
  );
  assert.ok(fixed.some((p) => p.path === "nodes.refund.params.role" && /fixed by its type/.test(p.message)));

  writeFileSync(join(pluginsDir(s.w.home), ".off.json"), JSON.stringify(["orders"]));
  readNodeSources(s.w.home, { fresh: true });
  const off = checkDoc(s.db, s.w.home, "totals", flow({ region: "eu" })).find((p) => p.code === "not-installed");
  assert.match(off?.message ?? "", /no node type orders\/look-up is installed/);
});
