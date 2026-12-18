// The flows module in the web UI, for the Flow page and its editor: every workflow with its live document, its
// problems, triggers and numbers, and recent runs with where each is (GET /api/flows); the catalog of node types for
// the editor's palette (GET /api/flows/types); one workflow's history; checking a document without saving it; saving
// a document or operations (each checked whole: a refused save answers `ok: false` with every problem and its path, so
// the editor can mark the node); promote, rollback, restore; starting, stopping and resuming runs; and the person's
// lock, as `radar flow` does.
import { isPerson } from "../lib/actor.ts";
import { type Doc, DocError, parseDoc, shapeOf, walk } from "../lib/workflow-doc.ts";
import { applyOps, parseOps } from "../nodes/ops.ts";
import { nodeType, nodeTypes, outcomesOf, outputsOf, type PortSpec, portsOf, readNodeSources, valueTypes } from "../nodes/types.ts";
import { viewDoc } from "../nodes/view.ts";
import type { Ctx } from "../resources/registry.ts";
import { HttpError, type UiRoute } from "../ui/routes.ts";
import * as execs from "./data/wf-execs.ts";
import * as runs from "./data/wf-runs.ts";
import { typeJson } from "./guide.ts";
import { numbersOf } from "./numbers.ts";
import { resumeRun, startRun, stopRun } from "./run.ts";
import { STARTERS } from "./starters.ts";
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
  type SaveOptions,
  saveWorkflow,
  setLocked,
} from "./store.ts";
import { triggersOf } from "./triggers.ts";

const NAME = "([a-z][a-z0-9-]*)";

/** Each node's outcomes and data ports, as its type gives them for this node, for the editor's handles; `open` when it
 *  takes any named input (its inputs are whatever it's given). */
function portsOfDoc(doc: Doc) {
  return Object.fromEntries(
    walk(doc.nodes).map(({ id, node }) => {
      const t = nodeType(node.type);
      const port = (p: PortSpec) => ({ name: p.name, type: p.type, ...(p.required ? { required: true } : {}) });
      return [
        id,
        t
          ? {
              outcomes: outcomesOf(t, node, { doc }).map((o) => o.name),
              inputs: portsOf(t, "inputs", node).map(port),
              outputs: outputsOf(t, node).map(port),
              open: typeof t.inputs === "function",
              trigger: Boolean(t.trigger),
              scope: t.scope ?? null,
            }
          : { outcomes: [], inputs: [], outputs: [], open: false, trigger: false, scope: null },
      ];
    }),
  );
}
const RUN = "(wr-[a-z0-9]+)";

function flows(c: Ctx) {
  return {
    flows: listWorkflows(c.db).map((w) => {
      const v = w.live ?? w.latest;
      return {
        name: w.name,
        version: v.version,
        live: w.live?.version ?? null,
        latest: w.latest.version,
        title: v.doc.title,
        about: v.doc.about ?? "",
        by: v.by,
        at: v.at,
        why: v.why,
        locked: isLocked(c.db, w.name),
        doc: v.doc,
        text: viewDoc(v.doc),
        problems: checkDoc(c.db, c.home, w.name, v.doc),
        triggers: triggersOf(c, w.name),
        numbers: numbersOf(c.db, w.name, v.doc),
      };
    }),
    runs: runs
      .recent(c.db, { limit: 100 })
      .filter((r) => !r.parent)
      .slice(0, 30)
      .map((r) => ({
        id: r.id,
        workflow: r.workflow,
        version: r.version,
        title: r.title,
        by: r.by,
        trigger: r.trigger,
        status: r.status,
        end: r.ended_by,
        why: r.why,
        started_at: r.started_at,
        ended_at: r.ended_at,
        nodes: execs.ofRun(c.db, r.id).map((e) => ({
          node: e.node,
          scope: e.scope,
          status: e.status,
          outcome: e.outcome,
          attempt: e.attempt,
          ticket: e.job.ticket ?? null,
          ask: e.job.ask ?? null,
          run: e.job.run ?? null,
          error: e.error,
        })),
      })),
  };
}

/** Runs `f`; a FlowError as a 400 with its words. */
function words<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof FlowError || e instanceof DocError) throw new HttpError(400, e.message);
    throw e;
  }
}

/** Runs a save; a refused one answers with every problem instead of failing, so the editor can show them. */
function saving(f: () => object): object {
  try {
    return { ok: true, ...f() };
  } catch (e) {
    if (e instanceof DocError) return { ok: false, error: e.message, problems: e.problems };
    if (e instanceof FlowError) return { ok: false, error: e.message, problems: [] };
    throw e;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const ver = (v: unknown) => (typeof v === "number" ? v : Number.parseInt(str(v), 10) || undefined);

const optsOf = (b: Record<string, unknown>): SaveOptions => ({
  why: str(b.why),
  ...(str(b.hypothesis) ? { hypothesis: str(b.hypothesis) } : {}),
  removes: Array.isArray(b.removes) ? b.removes.filter((x): x is string => typeof x === "string") : [],
  ...(ver(b.base) !== undefined ? { base: ver(b.base) as number } : {}),
  draft: b.draft === true,
});

/** A document sent as JSON text or as an object. */
const docOf = (v: unknown) => (typeof v === "string" ? parseDoc(v) : shapeOf(structuredClone(v)));

export const FLOW_ROUTES: UiRoute[] = [
  { method: "GET", path: "/api/flows", handle: ({ c }) => flows(c) },
  /** The starter workflows a new one can begin from (`radar flow starters`). */
  { method: "GET", path: "/api/flows/starters", handle: () => ({ starters: STARTERS }) },
  {
    method: "GET",
    path: "/api/flows/types",
    handle: ({ c }) => {
      readNodeSources(c.home);
      return { types: nodeTypes().map(typeJson), values: valueTypes() };
    },
  },
  /** `POST /api/flows/apply` `{ name, ops }`: the operations applied to the version `radar flow edit` changes (the
   *  live one, else the newest), checked, nothing saved; what each did, the document, its problems and each node's
   *  ports. The editor's every change goes through here, so what it draws is what a save would keep. */
  {
    method: "POST",
    path: "/api/flows/apply",
    handle: async ({ c, body }) => {
      const b = await body();
      const name = str(b.name);
      return saving(() => {
        readNodeSources(c.home);
        const w = listWorkflows(c.db).find((x) => x.name === name);
        const v = w?.live ?? w?.latest;
        if (!w || !v) throw new FlowError(`no workflow ${name}`);
        const { doc, did } = applyOps(v.doc, parseOps(JSON.stringify(Array.isArray(b.ops) ? b.ops : [])));
        return { from: v.version, latest: w.latest.version, doc, did, problems: checkDoc(c.db, c.home, name, doc), ports: portsOfDoc(doc) };
      });
    },
  },
  /** `POST /api/flows/check` `{ doc, name? }`: its problems, saved or not. */
  {
    method: "POST",
    path: "/api/flows/check",
    handle: async ({ c, body }) => {
      const b = await body();
      return saving(() => {
        const d = docOf(b.doc);
        return { problems: checkDoc(c.db, c.home, str(b.name), d), text: viewDoc(d) };
      });
    },
  },
  {
    method: "GET",
    path: new RegExp(`/api/flows/${NAME}/history`),
    handle: ({ c, params }) => ({
      versions: historyOf(c.db, params[0] as string),
      live: liveVersion(c.db, params[0] as string)?.version ?? null,
    }),
  },
  /** `PATCH /api/flows/<name>` `{ doc, why, hypothesis?, removes?, base?, draft? }`: saves it as a new version. */
  {
    method: "PATCH",
    path: new RegExp(`/api/flows/${NAME}`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return saving(() => saveWorkflow(c.db, c.home, actor, params[0] as string, docOf(b.doc), optsOf(b)));
    },
  },
  /** `POST /api/flows/<name>/edit` `{ ops, why, … }`: operations on the live version. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/edit`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return saving(() =>
        editWorkflow(
          c.db,
          c.home,
          actor,
          params[0] as string,
          parseOps(typeof b.ops === "string" ? b.ops : JSON.stringify(b.ops ?? [])),
          optsOf(b),
        ),
      );
    },
  },
  /** `DELETE /api/flows/<name>?why=…`. */
  {
    method: "DELETE",
    path: new RegExp(`/api/flows/${NAME}`),
    handle: ({ c, actor, params, query }) =>
      words(() => {
        removeWorkflow(c.db, c.home, actor, params[0] as string, str(query.why));
        return { ok: true };
      }),
  },
  /** `POST /api/flows/<name>/promote` `{ version, why }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/promote`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return words(() => promote(c.db, c.home, actor, params[0] as string, ver(b.version) ?? 0, str(b.why)));
    },
  },
  /** `POST /api/flows/<name>/rollback` `{ why }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/rollback`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return words(() => rollback(c.db, c.home, actor, params[0] as string, str(b.why)));
    },
  },
  /** `POST /api/flows/<name>/restore` `{ version, why, draft? }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/restore`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return saving(() => restore(c.db, c.home, actor, params[0] as string, ver(b.version) ?? 0, optsOf(b)));
    },
  },
  /** `POST /api/flows/<name>/start` `{ title, brief?, repo?, stream?, input?, version? }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/start`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      const input = b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {};
      return words(() => {
        const r = startRun(c, actor, params[0] as string, {
          title: str(b.title),
          ...(str(b.brief) ? { brief: str(b.brief) } : {}),
          ...(str(b.repo) ? { repo: str(b.repo) } : {}),
          ...(str(b.stream) ? { stream: str(b.stream) } : {}),
          ...(ver(b.version) !== undefined ? { version: ver(b.version) as number } : {}),
          input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== "" && v !== null && v !== undefined)),
        });
        return { id: r.id, status: r.status };
      });
    },
  },
  /** `POST /api/flows/<name>/lock` `{ locked }`: the person's only. */
  {
    method: "POST",
    path: new RegExp(`/api/flows/${NAME}/lock`),
    handle: async ({ c, actor, params, body }) => {
      if (!isPerson(actor)) throw new HttpError(403, "locking a workflow is the person's");
      const name = params[0] as string;
      const locked = (await body()).locked !== false;
      return words(() => {
        setLocked(c.db, actor, name, locked);
        return { name, locked };
      });
    },
  },
  /** `POST /api/flow-runs/<id>/stop` `{ why }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flow-runs/${RUN}/stop`),
    handle: async ({ c, actor, params, body }) => {
      const why = str((await body()).why);
      return words(() => ({ id: stopRun(c, actor, params[0] as string, why).id }));
    },
  },
  /** `POST /api/flow-runs/<id>/resume` `{ why, at?, latest? }`. */
  {
    method: "POST",
    path: new RegExp(`/api/flow-runs/${RUN}/resume`),
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return words(() => ({
        id: resumeRun(c, actor, params[0] as string, {
          why: str(b.why),
          ...(str(b.at) ? { at: str(b.at) } : {}),
          latest: b.latest === true,
        }).id,
      }));
    },
  },
];
