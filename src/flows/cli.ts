// `radar flow`: workflows written in the workflow language (docs/plans/workflow-language.md). Reading them (the list,
// one as text or JSON, the guide, the node types, their numbers), changing them (a whole document or operations, each
// save checked whole; history, restore, promote, rollback), running them (start, runs, one run, stop, resume) and the
// person's lock. Who may change and start what is store.ts's.
import { readFileSync } from "node:fs";
import { Type } from "typebox";
import { bool, flag, need, UsageError } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { isPerson } from "../lib/actor.ts";
import { local, nowMs } from "../lib/time.ts";
import { DocError, parseDoc } from "../lib/workflow-doc.ts";
import { problemText } from "../nodes/check.ts";
import { eventType, eventTypes } from "../nodes/events.ts";
import { diffDocs, parseOps } from "../nodes/ops.ts";
import { newestType, nodeType, nodeTypes, parseTypeRef, readNodeSources } from "../nodes/types.ts";
import { viewDoc } from "../nodes/view.ts";
import { LOOP_MODES, type LoopMode } from "../tasks/loop.ts";
import * as execs from "./data/wf-execs.ts";
import * as inbox from "./data/wf-inbox.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";
import { open as openTry, of as triesOf } from "./data/wf-tries.ts";
import { dryRun, dryRunText } from "./dry-run.ts";
import { syncInbox } from "./events.ts";
import { guideText, typeJson, typesText, typeText } from "./guide.ts";
import { loopRows, loopWords, setTicketLoop } from "./loop.ts";
import { DEVELOPMENT } from "./nodes/development.ts";
import { nodeNotes, numbersOf, numbersText } from "./numbers.ts";
import { resumeRun, runNow, startRun, stopRun } from "./run.ts";
import { shadowByNode, shadowNodesText, shadowReport, shadowText } from "./shadow.ts";
import { STARTERS, starter } from "./starters.ts";
import {
  checkDoc,
  editWorkflow,
  FlowError,
  historyOf,
  isLocked,
  listWorkflows,
  liveVersion,
  promote,
  removeWorkflow,
  restore,
  rollback,
  type SaveResult,
  saveWorkflow,
  setLocked,
} from "./store.ts";
import { compare, compareText, startTry, stopTry } from "./tries.ts";
import { triggersOf } from "./triggers.ts";
import { setWebhook } from "./webhooks.ts";
import { whyRun, whyText } from "./why.ts";

const G = "roles";
const CTX = { proc: "cli", console: "info" } as const;

/** A document from --file (a path, or - for stdin). */
const fileText = (path: string) => readFileSync(path === "-" ? 0 : path, "utf8");

const listOf = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const num = (v: string | undefined, what: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v.replace(/^v/, ""));
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`${what} is a version number, not ${v}`);
  return n;
};

/** What a save says: its version, whether it's live, what changed, and its warnings. */
const savedText = (name: string, r: SaveResult) =>
  `Saved ${name} v${r.version}${r.live ? " (live: new runs take it)" : " (a draft: radar flow promote makes it live)"}.${r.changes.length ? `\n${r.changes.map((c) => `  ${c}`).join("\n")}` : ""}${r.warnings.length ? `\n\nWarnings:\n${problemText(r.warnings)}` : ""}\n`;

/** A save that was refused, with every problem. */
function saving<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof DocError && e.problems.length) throw new FlowError(`${e.message.split("\n")[0]}\n${problemText(e.problems)}`);
    throw e;
  }
}

const jobText = (j: Record<string, unknown>) =>
  j.ticket
    ? ` (${String(j.ticket)})`
    : j.ask
      ? ` (ask ${String(j.ask)})`
      : j.run
        ? ` (run ${String(j.run)})`
        : j.until
          ? ` (until ${local(Number(j.until))})`
          : "";

const runLine = (db: Parameters<typeof runNow>[0], r: RunRow) => {
  const where =
    r.status === "running"
      ? `at ${
          runNow(db, r)
            .running.filter((e) => e.job.scope !== true)
            .map((e) => `${e.node}${jobText(e.job)}`)
            .join(", ") || "starting"
        }`
      : r.status === "ended"
        ? `ended at ${r.ended_by}`
        : `${r.status}: ${r.why ?? ""}`;
  return `${r.id}  ${r.workflow} v${r.version}  ${local(r.started_at)}${r.trigger ? `  (by ${r.trigger})` : ""}  ${r.title}\n    ${where}`;
};

export const flowList = defineCommand({
  name: "flow",
  aliases: ["flows"],
  group: G,
  flags: ["json"],
  help: "radar flow                                      the workflows: graphs of typed nodes (radar flow guide explains them)",
  context: CTX,
  accepts: (pos) => pos.length === 0,
  run: (c, a) => {
    const all = listWorkflows(c.db);
    if (bool(a, "json")) return out(JSON.stringify(all, null, 2));
    if (!all.length) return out("No workflows. radar flow guide explains them; radar flow types lists what a node can be.\n");
    const live = runs.running(c.db);
    return out(
      `${all
        .map((w) => {
          const d = (w.live ?? w.latest).doc;
          const n = live.filter((r) => r.workflow === w.name).length;
          return `${w.name}  ${w.live ? `v${w.live.version} live` : "no live version"}${w.latest.version !== w.live?.version ? `, v${w.latest.version} newest` : ""}  ${Object.keys(d.nodes).length} nodes, ends ${Object.keys(d.ends).join(" | ") || "none"}${n ? `  (${n} running)` : ""}${isLocked(c.db, w.name) ? "  locked" : ""}\n    ${d.title}`;
        })
        .join("\n")}\n`,
    );
  },
});

export const flowGuide = defineCommand({
  name: "flow guide",
  group: G,
  help: "radar flow guide                                the workflow language on one page: the document, values, changing one, running one",
  context: CTX,
  run: () => out(guideText()),
});

export const flowTypes = defineCommand({
  name: "flow types",
  group: G,
  flags: ["json"],
  help: "radar flow types [--json]                       the node types a workflow can use, by category",
  context: CTX,
  run: (c, a) => {
    readNodeSources(c.home);
    return out(bool(a, "json") ? JSON.stringify(nodeTypes().map(typeJson), null, 2) : typesText());
  },
});

export const flowStarters = defineCommand({
  name: "flow starters",
  group: G,
  flags: ["json"],
  help: "radar flow starters [<starter>] [--json]        workflows to start from, and what each shows; one in full as JSON to save (flow set <name> --from <starter>)",
  context: CTX,
  run: (_c, a) => {
    const id = a.pos[0];
    if (id) {
      const s = starter(id);
      if (!s) throw new FlowError(`no starter ${id} (radar flow starters lists them)`);
      return out(`${JSON.stringify(s.doc, null, 2)}\n`);
    }
    if (bool(a, "json")) return out(JSON.stringify(STARTERS, null, 2));
    return out(
      `${STARTERS.map((s) => `${s.id}: ${s.title}\n  ${s.about}\n  Shows: ${s.shows.join(", ")}.`).join("\n\n")}\n\nSave one to change it: radar flow set <name> --from <starter> --why "…". radar flow starters <starter> prints it in full.\n`,
    );
  },
});

export const flowType = defineCommand({
  name: "flow type",
  group: G,
  flags: ["json"],
  help: "radar flow type <type> [--json]                 one node type in full: params, ports, outcomes, examples (core/agent, core/agent@1)",
  context: CTX,
  run: (c, a) => {
    readNodeSources(c.home);
    const ref = need(a.pos[0], "a node type (radar flow types lists them)");
    const t = parseTypeRef(ref) ? nodeType(ref) : newestType(ref);
    if (!t) throw new FlowError(`no node type ${ref} (radar flow types lists them)`);
    return out(bool(a, "json") ? JSON.stringify(typeJson(t), null, 2) : `${typeText(t)}\n`);
  },
});

export const flowShow = defineCommand({
  name: "flow show",
  group: G,
  flags: ["version", "json", "days"],
  help: "radar flow show <name> [--version n] [--json]   one workflow: each node in run order, what starts it, where each outcome goes, and its numbers",
  context: CTX,
  tool: {
    doc: "Read a workflow: its nodes in run order, what starts each, where each outcome goes, and each node's numbers from recent runs. json: the document itself, to change.",
    params: Type.Object({ name: Type.String(), version: Type.Optional(Type.String()), json: Type.Optional(Type.Boolean()) }),
    pos: ["name"],
  },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const version = num(flag(a, "version"), "--version");
    const v =
      liveVersion(c.db, name, version) ??
      (version === undefined ? (listWorkflows(c.db).find((w) => w.name === name)?.latest ?? null) : null);
    if (!v) throw new FlowError(`no workflow ${name}${version ? ` at version ${version}` : ""} (radar flow)`);
    if (bool(a, "json")) return out(`${JSON.stringify(v.doc, null, 2)}\n`);
    const live = liveVersion(c.db, name);
    const numbers = numbersOf(c.db, name, v.doc, { days: Number(flag(a, "days") ?? 30) });
    const warnings = checkDoc(c.db, c.home, name, v.doc);
    return out(
      `${viewDoc(v.doc, { header: `${name} v${v.version}${live?.version === v.version ? " (live)" : ""}`, numbers: nodeNotes(numbers) })}${warnings.length ? `\n\nProblems:\n${problemText(warnings)}` : ""}\n\nv${v.version} by ${v.by}, ${local(v.at)}: ${v.why}${v.hypothesis ? `\nHypothesis: ${v.hypothesis}` : ""}${isLocked(c.db, name) ? "\nLocked: only the person changes it." : ""}\n`,
    );
  },
});

export const flowCheck = defineCommand({
  name: "flow check",
  group: G,
  flags: ["file"],
  help: "radar flow check [<name>] --file <path|->        check a document without saving it: every problem, with its path and a fix",
  context: CTX,
  run: (c, a) => {
    const d = saving(() => parseDoc(fileText(need(flag(a, "file"), "--file <path> (or - for stdin)"))));
    const name = a.pos[0] ?? "";
    const ps = checkDoc(c.db, c.home, name, d);
    const before = name ? (liveVersion(c.db, name)?.doc ?? null) : null;
    const changes = before ? diffDocs(before, d) : [];
    return out(
      `${ps.length ? problemText(ps) : "No problems."}${changes.length ? `\n\nAgainst ${name}'s live version:\n${changes.map((x) => `  ${x}`).join("\n")}` : ""}\n`,
    );
  },
});

const saveFlags = ["why", "hypothesis", "removes", "base", "draft"] as const;
const saveOpts = (a: Parameters<typeof flag>[0]) => {
  const base = num(flag(a, "base"), "--base");
  return {
    why: flag(a, "why") ?? "",
    ...(flag(a, "hypothesis") ? { hypothesis: flag(a, "hypothesis") as string } : {}),
    removes: listOf(flag(a, "removes")),
    ...(base !== undefined ? { base } : {}),
    draft: bool(a, "draft"),
  };
};

export const flowSet = defineCommand({
  name: "flow set",
  group: G,
  flags: ["file", "from", ...saveFlags],
  text: { flags: ["hypothesis"] },
  help: [
    'radar flow set <name> --file <path|-> --why "…" [--hypothesis "…"] [--removes a,b] [--base n] [--draft]',
    "                                                  save a whole document as a new version (checked whole; --removes names nodes it drops)",
    'radar flow set <name> --from <starter> --why "…"  save a starter (radar flow starters) as it is, to change from there',
  ],
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const from = flag(a, "from");
    if (from && flag(a, "file")) throw new FlowError("give --file or --from, not both");
    const begun = from ? starter(from) : null;
    if (from && !begun) throw new FlowError(`no starter ${from} (radar flow starters lists them)`);
    const text = begun ? JSON.stringify(begun.doc) : fileText(need(flag(a, "file"), "--file <path> (or - for stdin), or --from <starter>"));
    return out(
      savedText(
        name,
        saving(() => saveWorkflow(c.db, c.home, c.actor, name, text, saveOpts(a))),
      ),
    );
  },
});

export const flowEdit = defineCommand({
  name: "flow edit",
  group: G,
  flags: ["ops", "file", ...saveFlags],
  help: [
    'radar flow edit <name> --ops \'<json>\' | --file <path> --why "…" [--hypothesis "…"] [--base n] [--draft]',
    "                                                  change the live version by operations (add, remove, set, connect, disconnect, end, unend, insert, replace, wrap)",
  ],
  context: CTX,
  tool: {
    doc: 'Change a workflow by operations, applied in order to its live version and saved as a new version, checked whole. ops is a JSON list: {"op":"set","path":"triage.params.role","value":"triager"}, {"op":"add","id":"review","node":{…}}, {"op":"connect","from":"triage.bug","to":"fix"}, {"op":"insert","id":"x","node":{…},"from":"a.done","to":"b"}, {"op":"wrap","id":"fix-loop","type":"core/loop@1","params":{"max":3},"nodes":["fix","checks"]}, remove, disconnect, end, unend, replace. radar flow guide has them all. Say why, and what it should do to the numbers (hypothesis).',
    params: Type.Object({
      name: Type.String(),
      ops: Type.String({ description: "the operations, as a JSON list" }),
      why: Type.String(),
      hypothesis: Type.Optional(Type.String()),
      base: Type.Optional(Type.String({ description: "the version you read: refused if it changed since" })),
      draft: Type.Optional(Type.Boolean()),
    }),
    pos: ["name"],
  },
  text: { flags: ["ops", "hypothesis"] },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const text = flag(a, "ops") ?? (flag(a, "file") ? fileText(flag(a, "file") as string) : undefined);
    const ops = parseOps(need(text, "--ops '<json>' or --file <path>"));
    const r = saving(() => editWorkflow(c.db, c.home, c.actor, name, ops, saveOpts(a)));
    return out(`${r.did.map((d) => `did: ${d}`).join("\n")}\n${savedText(name, r)}`);
  },
});

export const flowRm = defineCommand({
  name: "flow rm",
  aliases: ["flow remove"],
  group: G,
  flags: ["why"],
  help: 'radar flow rm <name> --why "…"                  remove a workflow (runs under way finish; its versions stay)',
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    removeWorkflow(c.db, c.home, c.actor, name, flag(a, "why") ?? "");
    return out(`Removed ${name}. Runs under way finish as they started; radar flow history ${name} has every version.\n`);
  },
});

export const flowHistory = defineCommand({
  name: "flow history",
  group: G,
  flags: ["json"],
  help: "radar flow history <name>                       every version: who changed it, when, why, what it should do, and what changed",
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const vs = historyOf(c.db, name);
    if (bool(a, "json")) return out(JSON.stringify(vs, null, 2));
    if (!vs.length) throw new FlowError(`no workflow ${name} has ever been saved`);
    const live = liveVersion(c.db, name)?.version;
    return out(
      `${vs
        .map((v) => {
          const from = v.parent ? (vs.find((x) => x.version === v.parent)?.doc ?? null) : null;
          const changes = v.doc ? diffDocs(from, v.doc) : [];
          return `v${v.version}${v.version === live ? " (live)" : ""}  ${local(v.at)}  ${v.by}${v.doc ? "" : "  (removed)"}${v.parent ? `  from v${v.parent}` : ""}\n    ${v.why}${v.hypothesis ? `\n    Hypothesis: ${v.hypothesis}` : ""}${changes.length ? `\n    ${changes.join("  ")}` : ""}`;
        })
        .join("\n")}\n`,
    );
  },
});

export const flowRestore = defineCommand({
  name: "flow restore",
  group: G,
  flags: ["why", "draft"],
  help: 'radar flow restore <name> <version> --why "…" [--draft]   save an old version again, as a new one',
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const v = num(need(a.pos[1], "the version to restore"), "the version") as number;
    return out(
      savedText(
        name,
        saving(() => restore(c.db, c.home, c.actor, name, v, { why: flag(a, "why") ?? "", draft: bool(a, "draft") })),
      ),
    );
  },
});

export const flowPromote = defineCommand({
  name: "flow promote",
  group: G,
  flags: ["why"],
  help: 'radar flow promote <name> <version> --why "…"   make a version live: new runs take it (runs under way keep theirs)',
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const v = saving(() =>
      promote(c.db, c.home, c.actor, name, num(need(a.pos[1], "the version"), "the version") as number, flag(a, "why") ?? ""),
    );
    return out(`${name} v${v.version} is live.\n`);
  },
});

export const flowRollback = defineCommand({
  name: "flow rollback",
  group: G,
  flags: ["why"],
  help: 'radar flow rollback <name> --why "…"            put the version the live one was made from back live',
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const v = saving(() => rollback(c.db, c.home, c.actor, name, flag(a, "why") ?? ""));
    return out(`${name} v${v.version} is live again.\n`);
  },
});

export const flowTry = defineCommand({
  name: "flow try",
  group: G,
  flags: ["version", "share", "why", "stop", "json"],
  help: 'radar flow try <name> [--version n --share 20 --why "…"] [--stop --why "…"] [--json]   send a share of new runs to a candidate version beside the live one, and compare them',
  context: CTX,
  tool: {
    doc: "Try a candidate version beside a workflow's live one: with version and share (1 to 50 percent of new runs) and why, it starts; with stop and why, the candidate takes no more runs; with neither, it compares the two over the try's runs (goal, guardrails, minutes, cost a run). A candidate that breaks a guardrail the live one keeps is stopped by Radar. Promote the candidate to end the try.",
    params: Type.Object({
      name: Type.String(),
      version: Type.Optional(Type.String()),
      share: Type.Optional(Type.String()),
      why: Type.Optional(Type.String()),
      stop: Type.Optional(Type.Boolean()),
    }),
    pos: ["name"],
  },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const version = num(flag(a, "version"), "--version");
    if (bool(a, "stop")) {
      const t = stopTry(c.db, c.actor, name, flag(a, "why") ?? "");
      return out(`${name}'s try of v${t.version} stopped: new runs take v${t.against}. Runs under way keep their version.\n`);
    }
    if (version !== undefined) {
      const share = num(need(flag(a, "share"), "--share <percent>"), "--share") as number;
      const t = saving(() => startTry(c.db, c.home, c.actor, name, version, share, flag(a, "why") ?? ""));
      return out(
        `${name} v${t.version} takes ${t.share}% of new runs beside v${t.against}; each run keeps the version it started on. radar flow try ${name} compares them.\n`,
      );
    }
    const t = openTry(c.db, name) ?? triesOf(c.db, name)[0];
    if (!t) return out(`${name} has no try. radar flow try ${name} --version <n> --share 20 --why "…" starts one.\n`);
    const cmp = compare(c.db, t);
    return out(bool(a, "json") ? JSON.stringify(cmp, null, 2) : compareText(cmp));
  },
});

export const flowWebhook = defineCommand({
  name: "flow webhook",
  group: G,
  help: "radar flow webhook <name> <node>               the person's: a new secret for a core/webhook node, and the URL to send to",
  context: { proc: "cli", console: "off" },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const node = need(a.pos[1], "its core/webhook node's id");
    const h = setWebhook(c, name, node);
    return out(
      [
        `Send ${name}'s ${node} webhooks to:`,
        `  URL:          ${h.urls[0]}${h.urls.length > 1 ? `   (or ${h.urls.slice(1).join(", ")}: whichever the sender can reach)` : ""}`,
        "  Method:       POST, with a JSON body (a CloudEvent, or any JSON)",
        `  Secret:       ${h.secret}`,
        "  Signature:    X-Hub-Signature-256: sha256=<HMAC-SHA256 of the body, hex> (as GitHub sends it), or X-Gitea-Signature: <hex>",
        "",
        `The secret is shown once (it's in Radar's vault as ${h.vaultName}); running this again makes a new one and the old one stops working. The conductor listens on port ${c.cfg.hookPort} once a webhook is set up (within a minute). Deliveries with the same id (ce-id, X-GitHub-Delivery or X-Request-Id) start one run.`,
      ].join("\n"),
    );
  },
});

export const flowNumbers = defineCommand({
  name: "flow numbers",
  group: G,
  flags: ["days", "version", "json"],
  help: "radar flow numbers <name> [--days 30] [--version n] [--json]   how its runs end, its goal, and each node's outcomes, time and cost",
  context: CTX,
  tool: {
    doc: "A workflow's numbers over recent runs: how runs end, its goal's metric and guardrails, and per node how often each outcome came, median minutes, cost and contract. Read before and after changing one.",
    params: Type.Object({ name: Type.String(), days: Type.Optional(Type.String()), version: Type.Optional(Type.String()) }),
    pos: ["name"],
  },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const version = num(flag(a, "version"), "--version");
    const days = Number(flag(a, "days") ?? 30);
    const live = liveVersion(c.db, name, version);
    const n = numbersOf(c.db, name, live?.doc ?? null, { days, ...(version !== undefined ? { version } : {}) });
    // The development workflow decides in shadow beside the loop's code: its decisions are its only numbers so far.
    const shadow = name === DEVELOPMENT ? shadowByNode(shadowReport(c.db, nowMs() - days * 86_400_000), version) : [];
    if (bool(a, "json")) return out(JSON.stringify(shadow.length ? { ...n, shadow } : n, null, 2));
    return out([numbersText(n), shadowNodesText(shadow, days)].filter(Boolean).join("\n\n"));
  },
});

/** `--<what> name=value`, repeated, as a record. */
const pairs = (a: Parameters<typeof flag>[0], what: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const kv of a.flags.get(what) ?? []) {
    const i = kv.indexOf("=");
    if (i < 1) throw new UsageError(`--${what} takes name=value, not ${kv}`);
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
};

export const flowWhy = defineCommand({
  name: "flow why",
  group: G,
  flags: ["json"],
  help: "radar flow why <run> [--json]                   what a run did and where to look first: a failed contract, an error, then what took its cost, time or rework",
  context: CTX,
  tool: {
    doc: "Explain a run from its records, most certain first: the first contract that failed, errors and timeouts, the node it stuck at, then the node that took most of its cost, time or rework. Use before changing a workflow that missed its goal.",
    params: Type.Object({ run: Type.String() }),
    pos: ["run"],
  },
  run: (c, a) => {
    const id = need(a.pos[0], "a run's id (radar flow runs)");
    const w = whyRun(c.db, id);
    if (!w) throw new FlowError(`no run ${id} (radar flow runs)`);
    return out(bool(a, "json") ? JSON.stringify({ ...w, run: { ...w.run, doc: undefined } }, null, 2) : whyText(w));
  },
});

export const flowShadow = defineCommand({
  name: "flow shadow",
  group: G,
  flags: ["days", "json"],
  help: "radar flow shadow [--days 14] [--json]          the development loop's decisions beside what the development workflow would choose",
  context: CTX,
  tool: {
    doc: "The development loop in shadow: each decision Radar's code made (checks, the review gate, a PR's step-back, landing) beside what the live development workflow's params would have chosen, with every difference. Use before changing the development workflow, and to see what a changed limit would have done.",
    params: Type.Object({ days: Type.Optional(Type.String()) }),
  },
  run: (c, a) => {
    const days = num(flag(a, "days"), "--days") ?? 14;
    const r = shadowReport(c.db, nowMs() - days * 86_400_000);
    return out(bool(a, "json") ? JSON.stringify(r, null, 2) : shadowText(r, days));
  },
});

export const flowLoop = defineCommand({
  name: "flow loop",
  group: G,
  flags: ["json"],
  help: "radar flow loop [<ticket> [graph|shadow|code]] [--json]   who runs each ticket's development loop, or switch one ticket's",
  context: CTX,
  tool: {
    doc: "Who runs each ticket's development loop: the graph (a run of its development workflow), the code, or the code with the workflow compared in shadow. With a ticket and a mode, switches that ticket: to code mid-flight stops its run and the code goes on from where the ticket is. New tickets follow radar workflow set --loop.",
    params: Type.Object({ ticket: Type.Optional(Type.String()), mode: Type.Optional(Type.String()) }),
    pos: ["ticket", "mode"],
  },
  run: (c, a) => {
    const [id, mode] = a.pos;
    if (id && mode) {
      if (!(LOOP_MODES as readonly string[]).includes(mode)) throw new UsageError(`graph, shadow or code, not "${mode}"`);
      const r = setTicketLoop(c, id, mode as LoopMode, c.actor);
      return out(`${id}'s loop: ${loopWords(r.mode)}${r.run ? ` (run ${r.run})` : ""}.\n`);
    }
    const rows = loopRows(c.db).filter((r) => !id || r.ticket === id);
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    if (!rows.length)
      return out(id ? `${id} has no development loop pinned yet: it pins when first claimed.\n` : "No ticket's loop pinned yet.\n");
    return out(
      `${rows.map((r) => `  ${r.ticket.padEnd(10)} ${loopWords(r.mode).padEnd(22)} ${r.workflow}${r.run ? `  run ${r.run} (${r.status})` : ""}${r.why ? `\n${" ".repeat(13)}${r.why}` : ""}`).join("\n")}\n`,
    );
  },
});

export const flowDryRun = defineCommand({
  name: "flow dry-run",
  group: G,
  flags: ["version", "replay", "ticket", "assume", "input", "title", "json"],
  help: "radar flow dry-run <name> [--version n] [--replay <run> | --ticket <id>] [--assume node=outcome]… [--input k=v]…   the path a version takes, with nothing filed, asked, run or sent",
  context: CTX,
  tool: {
    doc: "Run a version (the newest unless given) with every node that reaches outside Radar ended at once: by what it ended by in a replayed run, by what a ticket's development loop did (its events, whoever ran it), by an assumed outcome, or by its first result. Shows the path a change would take before it spends anything; with a ticket, whether a development workflow walks the path that ticket took.",
    params: Type.Object({
      name: Type.String(),
      version: Type.Optional(Type.String()),
      replay: Type.Optional(Type.String()),
      ticket: Type.Optional(Type.String()),
      assume: Type.Optional(Type.Array(Type.String())),
    }),
    pos: ["name"],
  },
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const version = num(flag(a, "version"), "--version");
    const replay = flag(a, "replay");
    const d = saving(() =>
      dryRun(c, c.actor, name, {
        ...(version !== undefined ? { version } : {}),
        ...(replay ? { replay } : {}),
        ...(flag(a, "ticket") ? { ticket: flag(a, "ticket") as string } : {}),
        assume: pairs(a, "assume"),
        input: pairs(a, "input"),
        ...(flag(a, "title") ? { title: flag(a, "title") as string } : {}),
      }),
    );
    return out(
      bool(a, "json") ? JSON.stringify(d, null, 2) : `${d.problems.length ? `${problemText(d.problems)}\n\n` : ""}${dryRunText(d, replay)}`,
    );
  },
});

export const flowStart = defineCommand({
  name: "flow start",
  group: G,
  flags: ["title", "brief", "repo", "stream", "input", "version"],
  help: 'radar flow start <name> --title "…" [--input k=v]… [--brief "…"] [--repo r] [--stream s] [--version n]   start a run: its work is filed as you',
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    const input = pairs(a, "input");
    const version = num(flag(a, "version"), "--version");
    const r = saving(() =>
      startRun(c, c.actor, name, {
        title: flag(a, "title") ?? "",
        brief: flag(a, "brief") ?? "",
        repo: flag(a, "repo") ?? null,
        stream: flag(a, "stream") ?? null,
        input,
        ...(version !== undefined ? { version } : {}),
      }),
    );
    return out(`Started ${runLine(c.db, r)}\nradar flow run ${r.id} follows it.\n`);
  },
});

export const flowRuns = defineCommand({
  name: "flow runs",
  group: G,
  flags: ["flow", "all", "json"],
  help: "radar flow runs [--flow name] [--all]           runs running or stuck, and where each is (--all: ended ones too)",
  context: CTX,
  run: (c, a) => {
    const workflow = flag(a, "flow");
    const list = runs
      .recent(c.db, { ...(workflow ? { workflow } : {}), limit: 200 })
      .filter((r) => !r.parent && (bool(a, "all") || r.status === "running" || r.status === "stuck"));
    if (bool(a, "json"))
      return out(
        JSON.stringify(
          list.map(({ doc: _d, ...r }) => r),
          null,
          2,
        ),
      );
    if (!list.length) return out(`No runs${bool(a, "all") ? "" : " running or stuck (--all for every run)"}.\n`);
    return out(`${list.map((r) => runLine(c.db, r)).join("\n")}\n`);
  },
});

export const flowRun = defineCommand({
  name: "flow run",
  group: G,
  flags: ["json"],
  help: "radar flow run <id>                             one run: every node it ran, its outcome, and what it waits on",
  context: CTX,
  run: (c, a) => {
    const id = need(a.pos[0], "a run's id (wr-…)");
    const r = runs.get(c.db, id);
    if (!r) throw new UsageError(`no run ${id} (radar flow runs)`);
    const rows = execs.ofRun(c.db, id);
    if (bool(a, "json")) return out(JSON.stringify({ run: { ...r, doc: undefined }, nodes: rows }, null, 2));
    const under = rows.flatMap((e) => (e.job.run ? [String(e.job.run)] : []));
    return out(
      `${runLine(c.db, r)}\n${rows
        .filter((e) => e.status !== "skipped")
        .map(
          (e) =>
            `  ${local(e.started_at, "time")}  ${e.scope ? `${e.scope}/` : ""}${e.node}${e.attempt > 1 ? ` (try ${e.attempt})` : ""}${jobText(e.job)}  ${e.status === "running" ? "now" : e.status === "cancelled" ? `stopped here: ${e.error ?? ""}` : `→ ${e.outcome}`}${e.error && e.status === "ended" ? ` (${e.error})` : ""}${Object.keys(e.outputs).length ? `\n      ${JSON.stringify(e.outputs)}` : ""}${e.contract?.length ? `\n      contract failed: ${e.contract.join(", ")}` : ""}`,
        )
        .join("\n")}${under.length ? `\nRuns under it: ${under.join(", ")}` : ""}\n`,
    );
  },
});

export const flowStop = defineCommand({
  name: "flow stop",
  group: G,
  flags: ["why"],
  help: 'radar flow stop <id> --why "…"                  stop a run and the runs under it (their tickets are left as they are)',
  context: CTX,
  run: (c, a) => {
    const r = stopRun(c, c.actor, need(a.pos[0], "a run's id (wr-…)"), flag(a, "why") ?? "");
    const tickets = execs.ofRun(c.db, r.id).flatMap((e) => (e.status === "cancelled" && e.job.ticket ? [String(e.job.ticket)] : []));
    return out(
      `Stopped ${r.id}.${tickets.length ? ` Its tickets ${tickets.join(", ")} are left as they are: cancel any that shouldn't go on.` : ""}\n`,
    );
  },
});

export const flowResume = defineCommand({
  name: "flow resume",
  group: G,
  flags: ["at", "latest", "why"],
  help: 'radar flow resume <id> [--at node] [--latest] --why "…"   start a stuck run again: the node it stuck at (or --at) runs again; --latest moves it to the live version',
  context: CTX,
  run: (c, a) => {
    const at = flag(a, "at");
    const r = saving(() =>
      resumeRun(c, c.actor, need(a.pos[0], "a run's id (wr-…)"), {
        why: flag(a, "why") ?? "",
        latest: bool(a, "latest"),
        ...(at ? { at } : {}),
      }),
    );
    return out(`Resumed ${runLine(c.db, r)}\n`);
  },
});

export const flowTriggers = defineCommand({
  name: "flow triggers",
  group: G,
  flags: ["json"],
  help: "radar flow triggers                             what starts runs by itself: each workflow's schedules and events, and runs today",
  context: CTX,
  run: (c, a) => {
    const all = listWorkflows(c.db).flatMap((w) => triggersOf(c, w.name).map((t) => ({ workflow: w.name, by: w.live?.by ?? "", ...t })));
    if (bool(a, "json")) return out(JSON.stringify(all, null, 2));
    if (!all.length) return out("No triggers. A core/schedule or core/event node starts runs by itself (radar flow type core/event).\n");
    return out(
      `${all.map((t) => `${t.workflow}.${t.node}  ${t.type}\n    ${t.today} of ${t.max} runs today; started as ${t.by}`).join("\n")}\n`,
    );
  },
});

export const flowEvents = defineCommand({
  name: "flow events",
  group: G,
  flags: ["recent", "json"],
  help: "radar flow events [<type>] [--recent n]         the events a workflow can start or wait on: each type, or one with its fields and the latest that came",
  context: CTX,
  tool: {
    doc: "The typed events a core/event trigger or a core/wait can name: every type, or one type's data fields and the latest events of it (sensitive ones shown only to the person).",
    params: Type.Object({ type: Type.Optional(Type.String()), recent: Type.Optional(Type.String()) }),
    pos: ["type"],
  },
  run: (c, a) => {
    const name = a.pos[0];
    if (!name) {
      const all = eventTypes();
      if (bool(a, "json"))
        return out(
          JSON.stringify(
            all.map((t) => ({ type: t.type, about: t.about, sensitive: Boolean(t.sensitive) })),
            null,
            2,
          ),
        );
      return out(
        `${all.map((t) => `${t.type.padEnd(24)} ${t.about}${t.sensitive ? " (sensitive)" : ""}`).join("\n")}\n\nA name with no dot is a kind in Radar's log, read as it is (created, flow_signal). radar flow events <type> gives one's fields.\n`,
      );
    }
    const t = eventType(name);
    if (!t) throw new FlowError(`no event type ${name} (radar flow events lists them)`);
    syncInbox(c.db);
    const show = isPerson(c.actor) || !t.sensitive;
    const recent = inbox.recent(c.db, name, num(flag(a, "recent"), "--recent") ?? 5);
    if (bool(a, "json"))
      return out(
        JSON.stringify(
          { type: t.type, about: t.about, data: t.data, recent: recent.map((r) => ({ ...r, data: show ? r.data : "(sensitive)" })) },
          null,
          2,
        ),
      );
    const fields = Object.entries(t.data.properties).map(
      ([k, v]) => `  event.data.${k.padEnd(12)} ${(v as { description?: string }).description ?? ""}`,
    );
    const latest = recent.map(
      (r) =>
        `  ${local(r.time)}  ${r.subject}${show ? `  ${JSON.stringify(r.data).slice(0, 160)}` : "  (sensitive: only the person sees its data)"}`,
    );
    return out(
      `${t.type}: ${t.about}${t.sensitive ? " (sensitive: a run forgets it after its retention)" : ""}\n  event.id, event.source, event.type, event.subject, event.time\n${fields.join("\n")}\n${latest.length ? `\nLatest:\n${latest.join("\n")}` : "\nNone kept yet."}\n`,
    );
  },
});

export const flowLock = defineCommand({
  name: "flow lock",
  group: G,
  help: "radar flow lock <name>                          yours: only you change it from now on (unlock: radar flow unlock <name>)",
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    setLocked(c.db, c.actor, name, true);
    return out(`Locked ${name}: only you change it now.\n`);
  },
});

export const flowUnlock = defineCommand({
  name: "flow unlock",
  group: G,
  help: "radar flow unlock <name>                        Radar may change it again",
  context: CTX,
  run: (c, a) => {
    const name = need(a.pos[0], "a workflow's name");
    setLocked(c.db, c.actor, name, false);
    return out(`Unlocked ${name}: Radar may change it again.\n`);
  },
});

export const FLOW_COMMANDS = [
  flowList,
  flowGuide,
  flowTypes,
  flowStarters,
  flowType,
  flowShow,
  flowCheck,
  flowSet,
  flowEdit,
  flowRm,
  flowHistory,
  flowRestore,
  flowPromote,
  flowTry,
  flowWebhook,
  flowRollback,
  flowNumbers,
  flowWhy,
  flowDryRun,
  flowShadow,
  flowLoop,
  flowStart,
  flowRuns,
  flowRun,
  flowResume,
  flowStop,
  flowTriggers,
  flowEvents,
  flowLock,
  flowUnlock,
];
