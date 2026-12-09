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

/** A request to a module's route: the context, the actor (the person, `… via ui`) and the JSON body, read on demand. */
export type RouteRequest = { c: Ctx; actor: string; query: Record<string, string>; body: () => Promise<Record<string, unknown>> };

export type UiRoute = { method: "GET" | "POST"; path: string; handle: (r: RouteRequest) => unknown | Promise<unknown> };

export const UI_ROUTES = point<UiRoute>("ui-routes");
