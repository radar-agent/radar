// `radar render <file.md|draft:id>`: Markdown as a styled document or deck (src/render/render.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "../../render/render.ts";
import { getDraft } from "../../voices/drafts.ts";
import { flag, need, readInput, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "render",
  help: "radar render <file.md|draft:id> [--style radar] [--as doc|slides] [--out file.html]",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const target = need(a.pos[0], "file or draft:id");
    const d = target.startsWith("draft:") ? getDraft(c.db, target.slice(6)) : null;
    const md = d ? readFileSync(d.path, "utf8") : readInput(target);
    const as = (flag(a, "as") ?? "doc") as "doc" | "slides";
    if (as !== "doc" && as !== "slides") throw new UsageError("--as doc|slides");
    const r = render(c.home, md, { style: flag(a, "style") ?? d?.style ?? c.cfg.outputStyle, as });
    const dest =
      flag(a, "out") ??
      join(
        c.home.documents,
        `${(d?.id ?? r.title)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 60)}.${as === "slides" ? "deck" : "doc"}.html`,
      );
    writeFileSync(dest, r.html);
    for (const i of r.issues) process.stderr.write(`  line ${i.line}: ${i.what}\n`);
    return out(`${dest}${r.issues.length ? ` (${r.issues.length} style issue(s) in the content, above)` : ""}`);
  },
});
