// `radar plugin runs [<name>]`: commands Radar ran for plugins in the background (jobs, page refreshes), how each ended
// and the end of its log; `radar plugin refresh <name> [<page>]`: builds a page again now.
import { bool, flag, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { findPlugin } from "../plugins.ts";
import { commandWords, RunError, recentRuns, startRun } from "../runs.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

export const runsCommand = defineCommand({
  name: "plugin runs",
  help: "radar plugin runs [<name>] [--log <run>] [--json]   commands Radar ran for plugins in the background (jobs, page refreshes): how each ended, and its log",
  flags: ["log", "json"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const id = flag(a, "log");
    const runs = recentRuns(c.db, a.pos[0] ?? null, id ? 500 : 20);
    if (id) {
      const r = runs.find((x) => x.id === id);
      if (!r) throw new UsageError(`no run ${id} (radar plugin runs)`);
      return out(`${r.id} ${r.plugin} ${r.words.join(" ")}: ${r.status}\nlog: ${r.log}\n\n${r.tail || "(nothing written)"}`);
    }
    if (bool(a, "json")) return out(JSON.stringify(runs, null, 2));
    if (!runs.length) return out("No background runs yet. A job with run, or a page's refresh, starts one.");
    return out(
      runs
        .map(
          (r) =>
            `${{ running: "…", ok: "✓", failed: "✗", lost: "?" }[r.status]} ${r.id}  ${local(r.started_at)}  ${r.plugin}${r.job ? `/${r.job}` : ""}: ${r.words.join(" ")}  ${r.status}${r.exit_code ? ` (exit ${r.exit_code})` : ""}${r.status === "failed" || r.status === "lost" ? `  (radar plugin runs --log ${r.id})` : ""}`,
        )
        .join("\n"),
    );
  },
});

export const refreshCommand = defineCommand({
  name: "plugin refresh",
  help: "radar plugin refresh <name> [<page>]   build one of its pages again now, in the background (its refresh command); radar plugin runs shows how it went",
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const p = findPlugin(c.home, name);
    if (!p) throw new UsageError(`no plugin ${name} (radar plugin list)`);
    const pages = p.manifest.radar.pages ?? [];
    const page = a.pos[1] ? pages.find((x) => x.name === a.pos[1]) : pages.find((x) => x.refresh);
    if (!page)
      throw new UsageError(
        `${name} has no page ${a.pos[1] ?? "with a refresh"} (its pages: ${pages.map((x) => x.name).join(", ") || "none"})`,
      );
    if (!page.refresh) throw new UsageError(`${name}'s ${page.name} page doesn't say how to build it (no refresh in its manifest)`);
    try {
      const r = startRun(c, c.actor, p, commandWords(page.refresh));
      return out(`Building ${name}'s ${page.name} page (${r.id}). radar plugin runs ${name} shows how it went.`);
    } catch (e) {
      if (e instanceof RunError) throw new UsageError(e.message);
      throw e;
    }
  },
});
