// Web routes modules add (src/lib/modules.ts). The server checks them after its own `/api/` routes; `handle` returns
// the JSON to send, a RawResponse for anything else (a picture, a page), or throws an HttpError for another status.
import { point } from "../lib/modules.ts";
import type { Ctx } from "../resources/registry.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** What a route sends that isn't JSON: bytes, their type, and headers of its own (a page's Content-Security-Policy). */
export class RawResponse {
  readonly body: Buffer | string;
  readonly type: string;
  readonly headers: Record<string, string>;
  constructor(body: Buffer | string, type: string, headers: Record<string, string> = {}) {
    this.body = body;
    this.type = type;
    this.headers = headers;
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
  /** Signs `what` with this server's secret: a link an `open` route checks, which only a signed-in page could have made. */
  sign: (what: string) => string;
};

/** `path` is the exact path, or a pattern matched against the whole path. */
export type UiRoute = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string | RegExp;
  handle: (r: RouteRequest) => unknown | Promise<unknown>;
  /** Checked before the session is: for a link that carries its own proof (`sign`), followed by a page with no session
   *  (one in a sandboxed frame). Its handler checks that proof first; `actor` is empty. */
  open?: boolean;
};

/** The route for a request, and its path's groups. */
export function findRoute(method: string, path: string, open = false): { route: UiRoute; params: string[] } | null {
  for (const route of UI_ROUTES.list()) {
    if (route.method !== method || Boolean(route.open) !== open) continue;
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
