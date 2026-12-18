// Recorded runs for the landing page's replay (site/app/components/replay.tsx): a workflow played through Radar's own
// engine in a scratch home, with a fictional shop and customer, and written as JSON the page animates. Nothing is drawn
// by hand: the graph is the saved workflow laid out as the web UI's Flow page lays it out (ELK, the same options), and
// every step, outcome, question and answer is what the engine recorded, at the times the script set.
//
//   node scripts/docs/replays.ts          writes site/app/data/replays.json
//
// It makes its own home in a new folder under the system's temp folder; it never reads ~/.radar.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const OUT = join(REPO, "site/app/data/replays.json");
const ROOT = mkdtempSync(join(tmpdir(), "radar-replays-"));
Object.assign(process.env, {
  RADAR_HOME: ROOT,
  RADAR_VAULT: "file",
  RADAR_NO_TMUTIL: "1",
  RADAR_NO_GPU_PROBE: "1",
  GIT_AUTHOR_NAME: "Alex Rivera",
  GIT_AUTHOR_EMAIL: "alex@example.com",
  GIT_COMMITTER_NAME: "Alex Rivera",
  GIT_COMMITTER_EMAIL: "alex@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
});

await import("../../src/cli/modules.ts");
const { openDb } = await import("../../src/data/db.ts");
const { loadConfig, writeDefaultConfig } = await import("../../src/lib/config.ts");
const { ensureHome, homeAt } = await import("../../src/lib/home.ts");
const { createLogger } = await import("../../src/lib/log.ts");
const { setClock } = await import("../../src/lib/time.ts");
const { addRepo } = await import("../../src/pool/pool.ts");
const { saveWorkflow } = await import("../../src/flows/store.ts");
const { advanceAll } = await import("../../src/flows/run.ts");
const { syncInbox } = await import("../../src/flows/events.ts");
const { fireTriggers } = await import("../../src/flows/triggers.ts");
const execs = await import("../../src/flows/data/wf-execs.ts");
const runs = await import("../../src/flows/data/wf-runs.ts");
const { addSource } = await import("../../src/memory/sources.ts");
const { answerAsk, getAsk } = await import("../../src/inbox/asks.ts");
const { finish } = await import("../../src/tasks/finish.ts");
const { claim, getTicket } = await import("../../src/tasks/tickets.ts");
type Doc = import("../../src/lib/workflow-doc.ts").Doc;
type Node = import("../../src/lib/workflow-doc.ts").Node;
type Actor = import("../../src/data/db.ts").Actor;

// The web UI's layout (packages/web/src/lib/flow.ts nodesLayout), with ELK's Node build: the same options and sizes.
const NODE_W = 228;
const NODE_H = 86;
const PILL_W = 128;
const PILL_H = 36;
const ELK = createRequire(join(REPO, "packages/web/package.json"))("elkjs/lib/elk.bundled.js");

const PERSON: Actor = "human:alex";
const START = Date.parse("2026-11-03T09:12:00Z");
const MIN = 60_000;

const home = homeAt(ROOT);
ensureHome(home);
writeDefaultConfig(home);
const cfg = loadConfig(home);
const db = openDb(home.db);
const log = createLogger({ dir: home.logs, proc: "conductor", console: "off" });
const wc = { db, home, cfg, log };
const ctx = { db, home, wc };

const code = join(ROOT, "code", "billing");
mkdirSync(code, { recursive: true });
const git = (...args: string[]) => execFileSync("git", args, { cwd: code, encoding: "utf8" });
git("init", "-q", "-b", "main");
writeFileSync(join(code, "README.md"), "# billing\n\nInvoices and refunds for the shop.\n");
git("add", "-A");
git("commit", "-qm", "chore: initial import");
setClock(START - 60 * MIN);
addRepo(
  { db, home, log, actor: PERSON, budget: { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: 0 } },
  { path: code, pool_size: 1, fetch: false },
);

/** The hero workflow: a customer's report of wrong records, looked into, corrected by a reviewed script a person runs,
 *  and answered in the person's voice when the customer saw the mistake. `reply` says who answers the reply's question. */
function hero(reply: "person" | "lead"): Doc {
  const ask = (question: string, why: string, options: [string, string][], recommend: string, after: string[], to = "person"): Node => ({
    type: "core/ask@1",
    params: { question, why, options: options.map(([outcome, choice]) => ({ outcome, choice })), recommend, for: to },
    after,
  });
  return {
    radar: "workflow/1",
    title: "Fix a customer's records",
    about: "A customer reports something wrong in their account: find it, correct it safely, and tell them if they saw it.",
    nodes: {
      report: {
        type: "core/event@1",
        title: "A customer writes in",
        params: { event: "service.inbound", where: "event.data.service == 'intercom'", title: "{event.data.fromName}: {event.data.where}" },
      },
      look: {
        type: "core/agent@1",
        title: "Find what went wrong",
        after: ["report.fired"],
        params: { title: "Look into: {run.title}", brief: "{report.event.data.text}", stage: "research", repo: null },
        outcomes: ["records", "bug", "nothing"],
        outputs: { records: { type: "number" }, seen: { type: "bool" } },
      },
      write: {
        type: "core/agent@1",
        title: "Write the correction",
        after: ["look.records"],
        params: {
          title: "Correct {look.records} records: {run.title}",
          brief: "Write a script that corrects them, with a dry run that prints every change.",
          stage: "build",
          repo: "billing",
          on: ["handed-back"],
        },
      },
      check: {
        type: "core/agent@1",
        title: "Check it, fresh eyes",
        after: ["write.handed-back"],
        params: {
          title: "Check the correction: {run.title}",
          brief: "Read the script and its dry run. Is every change right, and nothing else touched?",
          stage: "research",
          repo: null,
          role: "reviewer",
        },
        outcomes: ["safe", "unsafe"],
      },
      apply: ask(
        "Run the correction on production?",
        "A second agent checked the script and its dry run: {check.result}.",
        [
          ["ran", "I ran it"],
          ["hold", "Hold it"],
        ],
        "ran",
        ["check.safe"],
      ),
      tell: {
        type: "core/switch@1",
        title: "Did the customer see it?",
        after: ["apply.ran"],
        params: { cases: [{ outcome: "tell", when: "look.seen" }], otherwise: "quiet" },
      },
      draft: {
        type: "core/agent@1",
        title: "Draft a reply, in your voice",
        after: ["tell.tell"],
        params: {
          title: "Reply to {run.title}",
          brief: "Write the reply in the person's voice, following on from the thread.",
          stage: "research",
          repo: null,
          role: "writer",
        },
        outputs: { reply: { type: "text" } },
      },
      send: ask(
        "Send this reply?",
        "{draft.reply}",
        [
          ["send", "Send it"],
          ["rewrite", "Rewrite it"],
        ],
        "send",
        ["draft.done"],
        reply,
      ),
      note: {
        type: "core/command@1",
        title: "Note it on the task",
        after: ["tell.quiet"],
        params: { command: "note", args: { text: "Corrected quietly: the customer never saw the wrong figures." } },
        inputs: { id: { from: "look.ticket" } },
      },
    },
    ends: {
      told: ["send.send"],
      "fixed-quietly": ["note.done"],
      held: ["apply.hold", "check.unsafe", "send.rewrite"],
      "not-records": ["look.bug", "look.nothing"],
    },
  } as unknown as Doc;
}

const at = (minutes: number) => setClock(START + minutes * MIN);
const step = () => {
  syncInbox(db);
  fireTriggers(ctx);
  advanceAll(ctx);
};
/** The task a run's node waits on, handed back by its worker as `radar done --handoff` does. */
function handBack(run: string, node: string, handoff: string) {
  const row = execs.runningOf(db, run).find((e) => e.node === node);
  const id = String(row?.job.ticket);
  const { epoch } = claim(db, "conductor", id, `replay-${id}`, cfg.leaseMs);
  finish(wc, `agent:worker-${id}`, id, epoch, "review", { handoff });
  step();
}
function answer(run: string, node: string, by: Actor, choice: number) {
  const row = execs.runningOf(db, run).find((e) => e.node === node);
  answerAsk(db, by, String(row?.job.ask), { choice });
  step();
}

let n = 0;
/** One run of the hero workflow, start to end, saved under its own name so the two can differ. */
function record(name: string, reply: "person" | "lead") {
  at(-30);
  saveWorkflow(db, home, PERSON, name, hero(reply), { why: "the landing page's replay" });
  step();
  at(0);
  addSource(db, home, "service:intercom", {
    kind: "conversation",
    title: `intercom: Jordan Lee in a conversation ${++n}`,
    text: "My November invoice charged VAT twice. My accountant noticed it.",
    meta: {
      service: "intercom",
      key: `conv-${n}:part-1`,
      from: "c-1042",
      fromName: "Jordan Lee",
      person: false,
      where: "invoice INV-2291",
      private: true,
      conversation: `conv-${n}`,
    },
  });
  step();
  const run = runs.recent(db, { workflow: name })[0]?.id as string;
  at(7);
  handBack(
    run,
    "look",
    'A tax rule changed on 1 November and the rounding step applied VAT a second time on 14 invoices. Jordan\'s was emailed, so the customer saw it.\n\n```json\n{"records": 14, "seen": true}\n```\n\nResult: records',
  );
  at(29);
  handBack(
    run,
    "write",
    "Wrote scripts/fix-double-vat.ts: recomputes VAT on the 14 invoices, dry run by default. The dry run lists 14 changes, each a total going down.",
  );
  at(40);
  handBack(
    run,
    "check",
    "All 14 changes match a hand calculation; nothing outside those invoices is touched. Run it with --apply.\n\nResult: safe",
  );
  at(78);
  answer(run, "apply", PERSON, 0);
  at(82);
  handBack(
    run,
    "draft",
    'Wrote the reply.\n\n```json\n{"reply": "Hi Jordan, you and your accountant were right: a tax change on 1 November added VAT twice to your invoice. We have corrected it, and the new invoice is in your account. Sorry for the trouble."}\n```',
  );
  at(reply === "lead" ? 83 : 96);
  answer(run, "send", reply === "lead" ? "agent:lead" : PERSON, 0);
  return run;
}

const you = record("fix-records", "person");
const radar = record("fix-records-lead", "lead");

/** What the page needs of a run: each node's steps in order, with what it said and who answered. */
function steps(run: string) {
  return execs.ofRun(db, run).map((e) => {
    const out: Record<string, unknown> = {
      node: e.node,
      status: e.status,
      outcome: e.outcome,
      start: (e.started_at - START) / MIN,
      end: e.ended_at === null ? null : (e.ended_at - START) / MIN,
    };
    if (e.job.ticket) out.task = getTicket(db, String(e.job.ticket))?.title ?? null;
    if (e.job.ask) {
      const a = getAsk(db, String(e.job.ask));
      out.question = a?.question;
      out.options = a?.options.map((o) => o.choice);
      out.answer = a?.choice !== null && a?.choice !== undefined ? a.options[a.choice]?.choice : null;
      out.by = a?.answered_by?.startsWith("human:") ? "you" : "Radar";
    }
    const said = e.job.ask ? "" : (e.handoff ?? "").split("\n\n")[0]?.trim();
    if (said) out.said = said;
    if (typeof e.outputs.reply === "string") out.said = e.outputs.reply;
    if (e.node === "report") out.said = "My November invoice charged VAT twice. My accountant noticed it.";
    if (typeof e.outputs.text === "string" && e.node === "note") out.said = String(e.outputs.text).trim();
    return out;
  });
}

async function layout(d: Doc) {
  const edges: { source: string; target: string; outcomes: string[] }[] = [];
  const add = (source: string, target: string, outcome: string) => {
    const e = edges.find((x) => x.source === source && x.target === target);
    if (e) e.outcomes.push(outcome);
    else edges.push({ source, target, outcomes: [outcome] });
  };
  const port = (p: string) => ({ node: p.slice(0, p.lastIndexOf(".")), port: p.slice(p.lastIndexOf(".") + 1) });
  for (const [id, node] of Object.entries(d.nodes)) for (const a of node.after ?? []) add(port(a).node, id, port(a).port);
  for (const [e, ps] of Object.entries(d.ends)) for (const a of ps) add(port(a).node, `end:${e}`, port(a).port);
  const out = await new ELK().layout({
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.spacing.nodeNode": "24",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
    children: [
      ...Object.keys(d.nodes).map((id) => ({ id, width: NODE_W, height: NODE_H })),
      ...Object.keys(d.ends).map((e) => ({ id: `end:${e}`, width: PILL_W, height: PILL_H })),
    ],
    edges: edges.map((e, i) => ({ id: `e${i}`, sources: [e.source], targets: [e.target] })),
  });
  const at = Object.fromEntries(
    (out.children as { id: string; x: number; y: number; width: number; height: number }[]).map((c) => [
      c.id,
      { x: c.x, y: c.y, w: c.width, h: c.height },
    ]),
  );
  return { width: out.width as number, height: out.height as number, at, edges };
}

// The shadow: Radar's development workflow decides beside the code. Pull requests' rounds go through the code's own
// decide() (src/tasks/loop.ts), which the flows module compares with the live workflow and records. Then the person
// saves versions with another step-back limit, and the same decisions are made again against each.
const { shipDevelopment, shadowReport } = await import("../../src/flows/shadow.ts");
const { DEVELOPMENT, LOOP_NODE } = await import("../../src/flows/nodes/development.ts");
const { liveVersion } = await import("../../src/flows/store.ts");
const { decide } = await import("../../src/tasks/loop.ts");
const { createTicket } = await import("../../src/tasks/tickets.ts");
at(200);
shipDevelopment(db, home);
type Round = { findingRounds: number; checkRounds: number };
const PRS: { title: string; rounds: Round[] }[] = [
  {
    title: "Saved carts on every device",
    rounds: [
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 0 },
    ],
  },
  {
    title: "Retry failed card payments",
    rounds: [
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 1 },
      { findingRounds: 0, checkRounds: 2 },
    ],
  },
  { title: "Search by product code", rounds: [{ findingRounds: 0, checkRounds: 0 }] },
  {
    title: "Gift messages at checkout",
    rounds: [
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 1, checkRounds: 0 },
    ],
  },
  {
    title: "Faster order history",
    rounds: [
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 0 },
    ],
  },
  {
    title: "VAT on invoices, per country",
    rounds: [
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 0 },
      { findingRounds: 0, checkRounds: 1 },
    ],
  },
];
const tickets = PRS.map((p) => createTicket(db, PERSON, { title: p.title, repo: "billing" }).id);
function decideAll() {
  PRS.forEach((p, i) => {
    for (const [k, r] of p.rounds.entries()) {
      const chose = decide(db, "step-back", tickets[i] as string, { ...r, rounds: k + 1 });
      if (chose !== "round") break;
    }
  });
}
const { walk } = await import("../../src/lib/workflow-doc.ts");
const stepBack = (doc: Doc) => walk(doc.nodes).find((x) => x.node.type.startsWith(`${LOOP_NODE["step-back"]}@`))?.node;
const stepBackNode = stepBack(liveVersion(db, DEVELOPMENT)?.doc as Doc);
if (!stepBackNode) throw new Error("the development workflow has no step-back node");
const shadow: Record<string, { pr: string; round: number; code: string; graph: string | null }[]> = {};
for (const limit of [3, 2, 4]) {
  at(210 + limit);
  const live = liveVersion(db, DEVELOPMENT);
  if (!live) throw new Error("no development workflow");
  const doc = structuredClone(live.doc);
  const node = stepBack(doc) as Node;
  node.params = { ...(node.params ?? {}), rounds: limit };
  const saved = saveWorkflow(db, home, PERSON, DEVELOPMENT, doc, { why: `step back after ${limit} rounds` });
  decideAll();
  shadow[String(limit)] = shadowReport(db, 0, 1000)
    .all.filter((x) => x.version === saved.version && x.at === "step-back")
    .map((x) => {
      const f = x.facts as { rounds: number };
      return { pr: PRS[tickets.indexOf(String(x.ticket))]?.title ?? "?", round: f.rounds, code: x.chose, graph: x.graph };
    });
}

const d = hero("person");
const graph = await layout(d);
const data = {
  about:
    "Recorded by scripts/docs/replays.ts: a fictional shop's workflow played through Radar's workflow engine. Times are minutes from the customer's message.",
  workflow: { name: "fix-records", title: d.title, about: d.about },
  nodes: Object.fromEntries(
    Object.entries(d.nodes).map(([id, node]) => [
      id,
      {
        type: node.type.replace(/@\d+$/, ""),
        title: node.title ?? id,
        role: (node.params?.role as string | undefined) ?? null,
        stage: (node.params?.stage as string | undefined) ?? null,
      },
    ]),
  ),
  ends: Object.keys(d.ends),
  graph,
  shadow,
  runs: {
    you: { endedBy: runs.get(db, you)?.ended_by, steps: steps(you) },
    radar: { endedBy: runs.get(db, radar)?.ended_by, steps: steps(radar) },
  },
};
for (const r of Object.values(data.runs))
  if (r.endedBy !== "told") throw new Error(`a recorded run ended by ${r.endedBy}, not told: ${JSON.stringify(r.steps, null, 1)}`);
setClock(null);
db.close();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(data, null, 1)}\n`);
console.log(`wrote ${OUT}: ${Object.keys(data.nodes).length} nodes, ${data.runs.you.steps.length} steps a run`);
