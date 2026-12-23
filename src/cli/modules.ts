// The modules Radar is built from (docs/ARCHITECTURE.md, "Core and modules"), loaded once when a process starts (src/cli/main.ts,
// and test/setup.ts for the tests). This is the only file that names a module: one line each, so taking one out is
// its folder and its line. `pnpm check:removable` does exactly that for each, and checks Radar still builds and starts.
// Each line is `(await import("../<id>/module.ts")).default,`, the module's folder named once.
import { loadModules, type Module } from "../lib/modules.ts";

// biome-ignore format: one module per line, so taking one out is deleting its line
export const MODULES: Module[] = [
  (await import("../invariants/module.ts")).default,
  (await import("../services/module.ts")).default,
  (await import("../ingest/module.ts")).default,
  (await import("../evals/module.ts")).default,
  (await import("../tools/module.ts")).default,
  (await import("../workflows/module.ts")).default,
  (await import("../flows/module.ts")).default,
  (await import("../plugins/module.ts")).default,
  (await import("../trackers/module.ts")).default,
  (await import("../stories/module.ts")).default,
  (await import("../fit/module.ts")).default,
  (await import("../ordered/module.ts")).default,
];

export const loaded = loadModules(MODULES);
