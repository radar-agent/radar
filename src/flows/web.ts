// The flows module in the web UI, for the Flow page: each flow's steps, what each runs and where each state takes it,
// its triggers and whether it's locked, and recent runs with where each is now (GET /api/flows); saving a flow from its
// JSON, starting, stopping and resuming a run, and the person's lock, as `radar flow` does.
import { isPerson } from "../lib/actor.ts";
import type { Ctx } from "../resources/registry.ts";
import { HttpError, type UiRoute } from "../ui/routes.ts";
import * as runs from "./data/flow-runs.ts";
import * as steps from "./data/flow-steps.ts";
import { resumeRun, runNow, startRun, stopRun } from "./engine.ts";
import {
  ASK_TIMEOUT,
  doesText,
  endsOf,
  FlowError,
  gaps,
  getFlow,
  isLocked,
  kindOf,
  listFlows,
  parseFlow,
  removeFlow,
  setFlow,
  setLocked,
} from "./flows.ts";
import { triggersOf, triggerText } from "./triggers.ts";

function flows(c: Ctx) {
  const recent = runs.recent(c.db, { limit: 100 });
  return {
    flows: listFlows(c.db).map((f) => ({
      name: f.name,
      version: f.version,
      title: f.body.title,
      about: f.body.about,
      start: f.body.start,
      ends: endsOf(f.body),
      by: f.by,
      at: f.at,
      locked: isLocked(c.db, f.name),
      inputs: Object.entries(f.body.inputs ?? {}).map(([name, v]) => ({ name, about: v.about ?? "", default: v.default ?? null })),
      triggers: triggersOf(c.db, f).map((t) => ({
        key: t.key,
        kind: t.trigger.schedule ? "schedule" : "event",
        what: triggerText(t.trigger),
        next: t.next,
        today: t.today,
      })),
      gaps: gaps(c.db, f.name, f.body),
      body: f.body,
      steps: Object.entries(f.body.steps).map(([id, s]) => ({
        id,
        title: s.title ?? id,
        kind: kindOf(s),
        does: doesText(s),
        flow: s.flow ?? null,
        role: s.ticket?.role ?? null,
        results: s.results ?? [],
        branches: Object.entries(s.parallel ?? {}).map(([name, b]) => ({ name, does: doesText(b), flow: b.flow ?? null })),
        timeout: s.timeout ?? (s.ask ? ASK_TIMEOUT : null),
        retry: s.retry ?? null,
        maxVisits: s.maxVisits ?? null,
        on: Object.entries(s.on).map(([state, to]) => ({ state, to })),
      })),
    })),
    runs: recent
      .filter((r) => !r.parent)
      .slice(0, 30)
      .map((r) => {
        const now = r.status === "running" ? runNow(c.db, r) : null;
        return {
          id: r.id,
          flow: r.flow,
          version: r.version,
          title: r.title,
          by: r.by,
          trigger: r.trigger,
          status: r.status,
          exit: r.exit,
          why: r.why,
          started_at: r.started_at,
          ended_at: r.ended_at,
          step: now?.step.step ?? null,
          ticket: now?.step.ticket ?? null,
          ask: now?.step.ask ?? null,
          branches: (now?.branches ?? []).map((b) => ({ name: b.branch, ticket: b.ticket, child: b.child, status: b.status })),
          states: now?.states ?? [],
          taken: steps.ofRun(c.db, r.id).map((s) => ({ step: s.step, ticket: s.ticket, child: s.child, left_on: s.left_on, next: s.next })),
        };
      }),
  };
}

/** Runs `f`, a FlowError as a 400 with its words. */
function words<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof FlowError) throw new HttpError(400, e.message);
    throw e;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const FLOW_ROUTES: UiRoute[] = [
  { method: "GET", path: "/api/flows", handle: ({ c }) => flows(c) },
  /** `PATCH /api/flows/<name>` `{ body: <the flow's JSON, as text>, why }`: saves it as a new version. */
  {
    method: "PATCH",
    path: /\/api\/flows\/([a-z0-9-]+)/,
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      const name = params[0] as string;
      return words(() => {
        const f = setFlow(c.db, c.home, actor, name, parseFlow(str(b.body)), str(b.why));
        return { name, version: f.version, gaps: gaps(c.db, name, f.body) };
      });
    },
  },
  /** `DELETE /api/flows/<name>?why=…`. */
  {
    method: "DELETE",
    path: /\/api\/flows\/([a-z0-9-]+)/,
    handle: ({ c, actor, params, query }) =>
      words(() => {
        removeFlow(c.db, actor, params[0] as string, str(query.why));
        return { ok: true };
      }),
  },
  /** `POST /api/flows/<name>/start` `{ title, brief?, repo?, stream?, input? }`. */
  {
    method: "POST",
    path: /\/api\/flows\/([a-z0-9-]+)\/start/,
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      const input = b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {};
      return words(() =>
        startRun(c.db, actor, params[0] as string, {
          title: str(b.title),
          ...(str(b.brief) ? { brief: str(b.brief) } : {}),
          ...(str(b.repo) ? { repo: str(b.repo) } : {}),
          ...(str(b.stream) ? { stream: str(b.stream) } : {}),
          input: Object.fromEntries(Object.entries(input).filter(([, v]) => typeof v === "string" && v !== "")) as Record<string, string>,
        }),
      );
    },
  },
  /** `POST /api/flows/<name>/lock` `{ locked }`: the person's only. */
  {
    method: "POST",
    path: /\/api\/flows\/([a-z0-9-]+)\/lock/,
    handle: async ({ c, actor, params, body }) => {
      if (!isPerson(actor)) throw new HttpError(403, "locking a flow is the person's");
      const name = params[0] as string;
      if (!getFlow(c.db, name)) throw new HttpError(404, `no flow ${name}`);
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
    path: /\/api\/flow-runs\/(fr-[a-z0-9]+)\/stop/,
    handle: async ({ c, actor, params, body }) => {
      const why = str((await body()).why);
      return words(() => stopRun(c.db, actor, params[0] as string, why));
    },
  },
  /** `POST /api/flow-runs/<id>/resume` `{ why, at?, latest? }`. */
  {
    method: "POST",
    path: /\/api\/flow-runs\/(fr-[a-z0-9]+)\/resume/,
    handle: async ({ c, actor, params, body }) => {
      const b = await body();
      return words(() =>
        resumeRun(c.db, actor, params[0] as string, {
          why: str(b.why),
          ...(str(b.at) ? { at: str(b.at) } : {}),
          latest: b.latest === true,
        }),
      );
    },
  },
];
