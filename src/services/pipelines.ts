// Radar's pipelines, as a service's sources reach them (src/pipelines/): built by whoever polls (the conductor, `radar
// services read`, the web UI) and passed in, so no service imports a pipeline.
import { pipelinesFor } from "../pipelines/pipelines.ts";
import type { ServiceCtx, SourceCtx } from "./service.ts";

/** A context for polling sources. */
export const sourceCtx = (c: ServiceCtx): SourceCtx => ({ ...c, pipes: pipelinesFor(c) });
