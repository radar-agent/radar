// `radar plugin install <name> [--programs]` and `radar plugin config <name> [key=value | key | key --clear]`.
import { bool, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { readValue } from "../../cli/prompt.ts";
import { isPerson } from "../../lib/actor.ts";
import { actionLines } from "../advice.ts";
import { ConfigError, describeSettings, setSetting } from "../config.ts";
import { InstallError, installPlugin } from "../install.ts";
import { findPlugin } from "../plugins.ts";
import { approveScopes, unapproved } from "../scopes.ts";
import { accessLines } from "./access.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

export const installCommand = defineCommand({
  name: "plugin install",
  help: "radar plugin install <name> [--programs]   install what it's missing into its data folder; asks you first to approve what it would use of your services; --programs (yours alone) also the programs radar plugin check lists for the whole machine (brew install …)",
  flags: ["programs"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const p = findPlugin(c.home, name);
    // What it may use of the person's services is asked first, as an app asks before it installs.
    if (p && isPerson(String(c.actor)) && process.stdin.isTTY && Object.keys(unapproved(c.db, p)).length) {
      process.stderr.write(`${accessLines(c.db, p).join("\n")}\n`);
      if (/^y(es)?$/i.test(readValue("Approve? (y/N)", false).trim())) {
        approveScopes(c, c.actor, p);
        process.stderr.write("Approved.\n\n");
      } else process.stderr.write(`Not approved: ${name} can't run until you do (radar plugin approve ${name}).\n\n`);
    }
    let r: ReturnType<typeof installPlugin>;
    try {
      r = installPlugin(c, c.actor, name, { programs: bool(a, "programs") });
    } catch (e) {
      if (e instanceof InstallError) throw new UsageError(e.message);
      throw e;
    }
    const lines: string[] = [];
    if (!r.ran.length && !r.skipped.length) lines.push(`${name} had nothing to install.`);
    for (const x of r.ran)
      lines.push(
        x.ok
          ? `✓ ${x.step.title}   (${Math.round(x.ms / 1000)}s)`
          : `✗ ${x.step.title} failed: ${x.step.argv.join(" ")} (in ${x.step.cwd})\n${x.output.replace(/^/gm, "    ")}`,
      );
    if (r.skipped.length)
      lines.push(
        `Not run: ${r.skipped.map((s) => s.argv.join(" ")).join(", ")}: a program for the whole machine, yours to OK. Run radar plugin install ${name} --programs to install it.`,
      );
    lines.push("", `${name} is ${r.after.status}.`);
    const next = actionLines(r.after);
    if (next.length) lines.push("Still to do:", ...next.map((l) => `  ${l}`));
    out(lines.join("\n"));
    return r.ran.some((x) => !x.ok) ? 1 : 0;
  },
});

export const configCommand = defineCommand({
  name: "plugin config",
  help: [
    "radar plugin config <name>   its settings (userConfig): what each is, and whether it's set",
    "radar plugin config <name> <key>=<value> | <key> [--clear]   set one (yours alone); a sensitive one is asked for and kept in Radar's vault",
  ],
  flags: ["clear"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    if (!findPlugin(c.home, name)) throw new UsageError(`no plugin ${name} (radar plugin list)`);
    const arg = a.pos[1];
    if (!arg) {
      const all = describeSettings(c, name);
      if (!all.length) return out(`${name} has no settings.`);
      return out(
        all
          .map(
            (s) =>
              `${s.set ? "✓" : s.required ? "✗" : "-"} ${s.key}${s.sensitive ? " (sensitive, in Radar's vault)" : ""}: ${s.title}${s.set ? (s.value !== null ? ` = ${s.value}` : " (set)") : s.required ? " (required, not set)" : " (not set)"}${s.description ? `\n    ${s.description}` : ""}`,
          )
          .join("\n"),
      );
    }
    const eq = arg.indexOf("=");
    const key = eq < 0 ? arg : arg.slice(0, eq);
    const entry = describeSettings(c, name).find((s) => s.key === key);
    try {
      if (bool(a, "clear")) {
        setSetting(c, c.actor, name, key, null);
        return out(`Cleared ${name}'s ${key}.`);
      }
      if (eq >= 0 && entry?.sensitive)
        throw new UsageError(
          `${key} is sensitive: don't put it on the command line (it lands in your shell history). Run radar plugin config ${name} ${key}, then type it`,
        );
      if (eq < 0 && !entry?.sensitive) throw new UsageError(`give it a value: radar plugin config ${name} ${key}=<value>`);
      const value = eq >= 0 ? arg.slice(eq + 1) : readValue(`${name} ${key}`).replace(/\r?\n$/, "");
      setSetting(c, c.actor, name, key, value);
      return out(`Set ${name}'s ${key}${entry?.sensitive ? " (in Radar's vault; agents never see it)" : ""}.`);
    } catch (e) {
      if (e instanceof ConfigError) throw new UsageError(e.message);
      throw e;
    }
  },
});
