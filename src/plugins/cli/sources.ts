// `radar plugin add`, `update` and `remove`: the person's (src/plugins/sources.ts). Adding runs nothing: it says what the
// plugin would run and what to do to make it ready. An update is shown before `--yes` applies it.
import { bool, flag, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { actionLines } from "../advice.ts";
import { checkCtx } from "../context.ts";
import { usedBy } from "../health.ts";
import { findPlugin } from "../plugins.ts";
import { checkPlugin } from "../requirements.ts";
import {
  abandon,
  addStaged,
  applyUpdate,
  compare,
  removePlugin,
  runsWhat,
  SourceError,
  setEnabled,
  stage,
  stageUpdate,
  unchanged,
} from "../sources.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

const usage = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof SourceError) throw new UsageError(e.message);
    throw e;
  }
};

export const addCommand = defineCommand({
  name: "plugin add",
  help: "radar plugin add <folder | git URL[#ref] | github:org/repo[#ref]> [<plugin>] [--path <subdir>]   copy a plugin in (from a marketplace, name it), pinned to its commit; runs nothing, and says what it would run (yours alone)",
  flags: ["path"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const spec = need(a.pos[0], "where the plugin is: a folder, a git URL, or a marketplace (github:org/repo)");
    const path = flag(a, "path");
    const p = usage(() => {
      const s = stage(c.home, spec, a.pos[1], path ? { subdir: path } : {});
      try {
        return addStaged(c, c.actor, s);
      } catch (e) {
        abandon(c.home, s);
        throw e;
      }
    });
    const pc = checkPlugin(checkCtx(c), p);
    const runs = runsWhat(p);
    const next = actionLines(pc);
    return out(
      [
        `Added ${p.name}${p.version ? ` ${p.version}` : ""} to ${p.root}. Nothing of it has run.`,
        ...(runs.length ? ["It runs, as you:", ...runs.map((r) => `  ${r}`)] : []),
        `Skills: ${p.skills.map((s) => s.name).join(", ") || "none"}${p.roles.length ? ` · roles: ${p.roles.map((r) => r.name).join(", ")}` : ""}`,
        `It's ${pc.status} here.`,
        ...(next.length ? ["What to do:", ...next.map((l) => `  ${l}`)] : []),
        `Give a role its skills: radar role set <role> --plugins ${p.name}`,
      ].join("\n"),
    );
  },
});

export const updateCommand = defineCommand({
  name: "plugin update",
  help: "radar plugin update <name> [--ref <branch|tag|commit>] [--yes]   fetch it again and show what changed in its manifest and in what runs code; --yes puts it in place (yours alone)",
  flags: ["ref", "yes"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    return usage(() => {
      const before = findPlugin(c.home, name);
      if (!before) throw new SourceError(`no plugin ${name} (radar plugin list)`);
      const s = stageUpdate(c, name, flag(a, "ref"));
      const ch = compare(before, s.plugin);
      if (unchanged(ch)) {
        abandon(c.home, s);
        return out(`${name} is up to date${s.sha ? ` (${s.sha.slice(0, 12)})` : ""}.`);
      }
      const lines = [
        `${name}: ${ch.version[0] ?? "?"} → ${ch.version[1] ?? "?"}${s.sha ? ` (${s.sha.slice(0, 12)})` : ""}`,
        ...(ch.manifest.length ? [`Its manifest changes: ${ch.manifest.join(", ")}`] : []),
        ...(ch.runs.length ? ["What runs code (read these before you apply it):", ...ch.runs.map((x) => `  ${x}`)] : []),
        ...(ch.other.length
          ? [`Other files: ${ch.other.length} (${ch.other.slice(0, 5).join(", ")}${ch.other.length > 5 ? ", …" : ""})`]
          : []),
      ];
      if (!bool(a, "yes")) {
        abandon(c.home, s);
        lines.push(`Nothing changed yet. Apply it: radar plugin update ${name}${flag(a, "ref") ? ` --ref ${flag(a, "ref")}` : ""} --yes`);
        return out(lines.join("\n"));
      }
      const p = applyUpdate(c, c.actor, s);
      const pc = checkPlugin(checkCtx(c), p);
      const next = actionLines(pc);
      lines.push(
        `Updated. The old copy is in Radar's trash. It's ${pc.status} here.`,
        ...(next.length ? ["What to do:", ...next.map((l) => `  ${l}`)] : []),
      );
      return out(lines.join("\n"));
    });
  },
});

export const removeCommand = defineCommand({
  name: "plugin remove",
  aliases: ["plugin rm"],
  help: "radar plugin remove <name>   take it out: its folder and its data folder go to Radar's trash, its settings are forgotten (yours alone)",
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const roles = usedBy(c.home).get(name) ?? [];
    const trashed = usage(() => removePlugin(c, c.actor, name));
    return out(
      [
        `Removed ${name}: ${trashed.join(", ")} ${trashed.length === 1 ? "is" : "are"} in Radar's trash (radar trash empty frees the space).`,
        ...(roles.length
          ? [`${roles.join(", ")} still name${roles.length === 1 ? "s" : ""} it: radar role set <role> --plugins … to drop it.`]
          : []),
      ].join("\n"),
    );
  },
});

const switchCommand = (on: boolean) =>
  defineCommand({
    name: on ? "plugin on" : "plugin off",
    aliases: [on ? "plugin enable" : "plugin disable"],
    help: on
      ? "radar plugin on <name>   switch a plugin back on: its skills, roles, MCP servers, commands and jobs are used again (yours alone)"
      : "radar plugin off <name>   switch a plugin off without removing it: nothing of it is used until it's on again (yours, or your lead's)",
    context: PLUGIN_CONTEXT,
    run: (c, a) => {
      const name = need(a.pos[0], "a plugin (radar plugin list)");
      const changed = usage(() => setEnabled(c, c.actor, name, on));
      if (!changed) return out(`${name} is already ${on ? "on" : "off"}.`);
      const roles = usedBy(c.home).get(name) ?? [];
      return out(
        on
          ? `${name} is on.`
          : [
              `${name} is off: its skills, roles, MCP servers, commands and jobs aren't used until radar plugin on ${name}.`,
              ...(roles.length
                ? [
                    `${roles.join(", ")} name${roles.length === 1 ? "s" : ""} it, and run${roles.length === 1 ? "s" : ""} without it meanwhile.`,
                  ]
                : []),
            ].join("\n"),
      );
    },
  });
export const onCommand = switchCommand(true);
export const offCommand = switchCommand(false);
