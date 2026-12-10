// The services module in the web UI: the Services page's API. The config is read fresh on each request, so an MCP
// server added with `radar mcp add` shows up without restarting the UI.
import { loadConfig } from "../lib/config.ts";
import { nowMs } from "../lib/time.ts";
import type { Ctx } from "../resources/registry.ts";
import { HttpError, type RouteRequest, type UiRoute } from "../ui/routes.ts";
import { allServices, serviceById } from "./index.ts";
import { sourceCtx } from "./pipelines.ts";
import { checkService, pollServices, type Service, ServiceError, serviceView, setOption, setSchedule } from "./service.ts";

function serviceOf(c: Ctx, id: string): Service {
  const s = serviceById(id, loadConfig(c.home));
  if (!s) throw new HttpError(404, `no service ${id}`);
  return s;
}
const sc = (r: RouteRequest) => ({ db: r.c.db, home: r.c.home, cfg: r.c.cfg, log: r.c.log, actor: r.actor });

export const ROUTES: UiRoute[] = [
  { method: "GET", path: "/api/services", handle: ({ c }) => allServices(loadConfig(c.home)).map((s) => serviceView(c.db, c.cfg, s)) },
  {
    method: "PATCH",
    path: /\/api\/services\/([a-z0-9-]+)/,
    handle: async (r) => {
      const s = serviceOf(r.c, r.params[0] as string);
      const { options, ...sched } = (await r.body()) as { options?: Record<string, string> } & Record<string, unknown>;
      try {
        for (const [k, v] of Object.entries(options ?? {})) setOption(r.c.db, r.actor, s, k, String(v));
        if (Object.keys(sched).length) setSchedule(r.c.db, r.actor, s, sched as never);
      } catch (e) {
        if (e instanceof ServiceError) throw new HttpError(400, e.message);
        throw e;
      }
      return serviceView(r.c.db, r.c.cfg, s);
    },
  },
  {
    method: "POST",
    path: /\/api\/services\/([a-z0-9-]+)\/check/,
    handle: async (r) => {
      const s = serviceOf(r.c, r.params[0] as string);
      await checkService(sc(r), s);
      return serviceView(r.c.db, r.c.cfg, s);
    },
  },
  {
    method: "POST",
    path: /\/api\/services\/([a-z0-9-]+)\/read/,
    handle: async (r) => {
      const s = serviceOf(r.c, r.params[0] as string);
      const found = await pollServices(sourceCtx(sc(r)), [s], nowMs(), { force: true });
      return {
        ...serviceView(r.c.db, r.c.cfg, s),
        message: found.found ? `Found ${found.found} new; Radar reads them next` : "Nothing new",
      };
    },
  },
];
