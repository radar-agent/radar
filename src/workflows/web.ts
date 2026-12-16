// The workflows module in the web UI: the Flow page's data (the stages, their edges, the workflows and the numbers),
// and the person changing or locking a workflow from it.
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import { stageStates } from "../prs/work-types.ts";
import type { Ctx } from "../resources/registry.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { allStages, ENDS } from "../tasks/stages.ts";
import { GENERAL } from "../tasks/streams.ts";
import { HttpError, type UiRoute } from "../ui/routes.ts";
import { stageNumbers } from "./numbers.ts";
import { getWorkflow, listWorkflows, type Rule, setLocked, setWorkflow, WorkflowError } from "./workflows.ts";

const DAY = 86_400_000;

/** The flow for some work: each stage, the role it runs now and why, its edges, and its numbers. */
function flow(c: Ctx, q: Record<string, string>) {
  const stream = q.stream ? (q.stream === GENERAL ? null : q.stream) : undefined;
  const repo = q.repo || null;
  const days = Math.max(1, Math.min(365, Number(q.days) || 30));
  const numbers = stageNumbers(c.db, nowMs() - days * DAY, q.workflow ? { workflow: q.workflow } : {});
  return {
    days,
    ends: ENDS,
    stages: allStages().map((s) => {
      const r = chooseRole({ db: c.db, home: null }, { stage: s.id, repo, ...(stream !== undefined ? { stream } : {}) });
      return {
        id: s.id,
        title: s.title,
        about: s.about,
        runs: s.runs,
        readOnly: s.readOnly,
        gated: s.gated,
        defaultRole: s.role,
        role: r.role,
        why: r.why,
        workflow: r.workflow,
        next: s.next,
        states: stageStates(s.id),
        numbers: numbers.filter((n) => n.stage === s.id),
      };
    }),
    workflows: listWorkflows(c.db),
  };
}

export const flowRoute: UiRoute = { method: "GET", path: "/api/workflows/flow", handle: ({ c, query }) => flow(c, query) };

/** `PATCH /api/workflows/<name>`: `{ stages?: {stage: Rule[]}, clear?: string[], streams?, repos?, title?, about?,
 *  off?, why }`, as `radar workflow set`. */
export const setRoute: UiRoute = {
  method: "PATCH",
  path: /\/api\/workflows\/([a-z0-9-]+)/,
  handle: async ({ c, actor, params, body }) => {
    const b = await body();
    try {
      return setWorkflow(
        c.db,
        c.home,
        actor,
        params[0] as string,
        {
          ...(b.stages ? { stages: b.stages as Record<string, Rule[]> } : {}),
          ...(Array.isArray(b.clear) ? { clear: b.clear as string[] } : {}),
          ...(Array.isArray(b.streams) ? { streams: b.streams as string[] } : {}),
          ...(Array.isArray(b.repos) ? { repos: b.repos as string[] } : {}),
          ...(typeof b.title === "string" ? { title: b.title } : {}),
          ...(typeof b.about === "string" ? { about: b.about } : {}),
          ...(typeof b.off === "boolean" ? { off: b.off } : {}),
        },
        typeof b.why === "string" ? b.why : "",
      );
    } catch (e) {
      if (e instanceof WorkflowError) throw new HttpError(400, e.message);
      throw e;
    }
  },
};

/** `POST /api/workflows/<name>/lock` `{ locked }`: the person's only. */
export const lockRoute: UiRoute = {
  method: "POST",
  path: /\/api\/workflows\/([a-z0-9-]+)\/lock/,
  handle: async ({ c, actor, params, body }) => {
    if (!isPerson(actor)) throw new HttpError(403, "locking a workflow is the person's");
    const name = params[0] as string;
    if (!getWorkflow(c.db, name)) throw new HttpError(404, `no workflow ${name}`);
    return setLocked(c.db, actor, name, (await body()).locked !== false);
  },
};
