// `radar plugin draft` and `release`: plugins Radar makes itself (src/plugins/drafts.ts). Any agent drafts; the lead or
// the person releases, and a release of a plugin already in use shows what changed before `--yes` moves it.
import { bool, flag, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { actionLines } from "../advice.ts";
import { checkCtx } from "../context.ts";
import { newDraft, releaseDraft } from "../drafts.ts";
import { checkPlugin } from "../requirements.ts";
import { runsWhat, SourceError } from "../sources.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

const usage = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof SourceError) throw new UsageError(e.message);
    throw e;
  }
};

export const draftCommand = defineCommand({
  name: "plugin draft",
  help: 'radar plugin draft <name> --description "…"   start a plugin of Radar\'s own in ~/.radar/plugins-drafts/<name>/ (a git repository, with one skill to fill in); nothing runs until radar plugin release',
  flags: ["description"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "the plugin's name");
    const dir = usage(() => newDraft(c, c.actor, name, flag(a, "description") ?? ""));
    return out(
      [
        `Started ${name} in ${dir}, committed.`,
        "Write it there (the plugin-maker:make skill has the steps), commit each change, then:",
        `  radar plugin check ${name} --draft     what it needs, and whether it reads`,
        `  radar plugin release ${name}           put its last commit in use (your lead, or the person)`,
      ].join("\n"),
    );
  },
});

export const releaseCommand = defineCommand({
  name: "plugin release",
  help: "radar plugin release <name> [--yes]   put Radar's draft of a plugin in use: its last commit, added the first time; after that, shows what changed and --yes moves it (the lead's or yours)",
  flags: ["yes"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a draft (in ~/.radar/plugins-drafts/)");
    const r = usage(() => releaseDraft(c, c.actor, name, { yes: bool(a, "yes") }));
    const sha = r.sha ? ` (${r.sha.slice(0, 12)})` : "";
    const lines: string[] = [];
    if (r.dirty.length)
      lines.push(
        `Not committed, so not released: ${r.dirty.slice(0, 8).join(", ")}${r.dirty.length > 8 ? ", …" : ""}. Commit them in the draft and release again.`,
      );
    const after = (p: Parameters<typeof checkPlugin>[1]) => {
      const pc = checkPlugin(checkCtx(c), p);
      const next = actionLines(pc);
      return [`It's ${pc.status} here.`, ...(next.length ? ["What to do:", ...next.map((l) => `  ${l}`)] : [])];
    };
    if (r.kind === "added") {
      const runs = runsWhat(r.plugin);
      lines.push(
        `Released ${name}${r.plugin.version ? ` ${r.plugin.version}` : ""}${sha}: it's in use, made by Radar. Nothing of it has run.`,
        ...(runs.length ? ["It runs, as the person:", ...runs.map((x) => `  ${x}`)] : []),
        `Skills: ${r.plugin.skills.map((s) => s.name).join(", ") || "none"}`,
        ...after(r.plugin),
      );
    } else if (r.kind === "unchanged") lines.push(`${name} in use is the draft's last commit${sha}: nothing to release.`);
    else {
      const ch = r.change;
      lines.push(
        `${name}: ${ch.version[0] ?? "?"} → ${ch.version[1] ?? "?"}${sha}`,
        ...(ch.manifest.length ? [`Its manifest changes: ${ch.manifest.join(", ")}`] : []),
        ...(ch.runs.length ? ["What runs code:", ...ch.runs.map((x) => `  ${x}`)] : []),
        ...(ch.other.length
          ? [`Other files: ${ch.other.length} (${ch.other.slice(0, 5).join(", ")}${ch.other.length > 5 ? ", …" : ""})`]
          : []),
        ...(r.applied
          ? ["Released: the old copy is in Radar's trash.", ...after(r.applied)]
          : [`Nothing changed yet. Move it: radar plugin release ${name} --yes`]),
      );
    }
    return out(lines.join("\n"));
  },
});
