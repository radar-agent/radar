// Web routes modules add (src/lib/modules.ts). The server checks them after its own `/api/` routes; `handle` returns
// the JSON to send, or throws an HttpError for any other status.
import { point } from "../lib/modules.ts";
import type { Ctx } from "../resources/registry.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A request to a module's route: the context, the actor (the person, `… via ui`), the path pattern's groups
 *  (`params[0]` is the first), the query, and the JSON body, read on demand. */
export type RouteRequest = {
  c: Ctx;
  actor: string;
  params: string[];
  query: Record<string, string>;
  /** The JSON body, refused over `limit` bytes (2 MB unless given). */
  body: (limit?: number) => Promise<Record<string, unknown>>;
};

/** `path` is the exact path, or a pattern matched against the whole path. */
export type UiRoute = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string | RegExp;
  handle: (r: RouteRequest) => unknown | Promise<unknown>;
};

/** The route for a request, and its path's groups. */
export function findRoute(method: string, path: string): { route: UiRoute; params: string[] } | null {
  for (const route of UI_ROUTES.list()) {
    if (route.method !== method) continue;
    if (typeof route.path === "string") {
      if (route.path === path) return { route, params: [] };
      continue;
    }
    const m = new RegExp(`^(?:${route.path.source})$`).exec(path);
    if (m) return { route, params: m.slice(1).map((x) => x ?? "") };
  }
  return null;
}

export const UI_ROUTES = point<UiRoute>("ui-routes");
