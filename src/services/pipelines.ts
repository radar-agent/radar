// Radar's pipelines, as a service's sources reach them: built by whoever polls (the conductor, `radar services read`,
// the web UI) and passed in, so no service imports a pipeline and the service registry stays importable from anywhere.
import { inbound } from "../ingest/inbound.ts";
import { ingest } from "../ingest/ingest.ts";
import type { Pipelines, ServiceCtx, SourceCtx } from "./service.ts";

export function pipelines(c: ServiceCtx): Pipelines {
  const ic = (actor: string) => ({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor });
  return {
    meeting: (m) => ingest(ic("agent:ingester"), m),
    inbound: (m) => inbound(ic(`service:${m.service}`), m),
  };
}

/** A context for polling sources. */
export const sourceCtx = (c: ServiceCtx): SourceCtx => ({ ...c, pipes: pipelines(c) });
