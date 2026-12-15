// `radar plugin list` and `radar plugin check <name>`: every installed plugin and whether it's ready here; one in full,
// each requirement and each skill, with what would make it ready. Reading only: nothing is installed or run but the
// programs whose versions it reads.
import { bool, flag, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import type { Ctx } from "../../cli/context.ts";
import { out } from "../../cli/output.ts";
import { UnknownHarness } from "../../harness/registry.ts";
import { actionLines, nextStep } from "../advice.ts";
import { binOwners } from "../bin.ts";
import { checkCtx } from "../context.ts";
import { draftDir } from "../drafts.ts";
import { findPlugin, type Plugin, readAll, readPlugin } from "../plugins.ts";
import { checkPlugin, type Finding, type PluginCheck, type Status } from "../requirements.ts";
import { approval, requestedScopes, scopeWords, unapproved } from "../scopes.ts";

export const PLUGIN_CONTEXT = { proc: "cli", console: "warn" } as const;

const MARK: Record<Status, string> = { ready: "✓", installable: "+", unavailable: "✗" };

const where = (c: Ctx, harness: string | undefined) => {
  try {
    return checkCtx(c, harness ? { harness } : {});
  } catch (e) {
    if (e instanceof UnknownHarness) throw new UsageError(e.message);
    throw e;
  }
};

const findingLine = (f: Finding) => `${MARK[f.status]} ${f.what}${f.fix && f.status !== "ready" ? `: ${f.fix}` : ""}`;

/** Where a plugin came from, in a sentence. */
export const originWords = (p: Plugin) =>
  p.origin === "built-in"
    ? "Built in: it comes with Radar"
    : `${p.origin === "made by Radar" ? "Made by Radar" : "Added"}${p.overrides ? ", in place of the built-in one of its name" : ""}`;

/** A plugin's check, as `radar plugin check` prints it. */
export function checkText(c: Ctx, name: string, harness?: string, draft = false): string {
  const p = draft ? readDraft(c, name) : findPlugin(c.home, name);
  if (!p) throw new UsageError(`no plugin ${name} (radar plugin list)`);
  const r = checkPlugin(where(c, harness), p);
  const lines = [
    `${p.name}${p.version ? ` ${p.version}` : ""} (${p.kind === "skill" ? "a skill on its own" : p.format === "codex" ? "a Codex plugin" : "a plugin"}): ${r.status}`,
    `  ${p.description || "(no description)"}`,
    draft
      ? `  A draft of Radar's, not in use yet (radar plugin release ${p.name}). Folder: ${p.root}`
      : `  ${originWords(p)}. Folder: ${p.root}`,
  ];
  const errors = p.problems.filter((x) => x.level === "error");
  const warnings = p.problems.filter((x) => x.level === "warning");
  if (errors.length) lines.push("Problems that stop it:", ...errors.map((x) => `  ✗ ${x.where}: ${x.says}`));
  if (warnings.length) lines.push("Worth knowing:", ...warnings.map((x) => `  - ${x.where}: ${x.says}`));
  if (r.findings.length) lines.push("Needs:", ...r.findings.map((f) => `  ${findingLine(f)}`));
  for (const s of r.skills) {
    const own = p.manifest.radar.skills?.[p.skills.find((x) => x.name === s.name)?.local ?? ""];
    lines.push(`Skill ${s.name}: ${s.status}${s.attended ? " (needs the person there)" : ""}`);
    if (own) lines.push(...s.findings.map((f) => `  ${findingLine(f)}`));
    if (s.compatibility) lines.push(`  Its own words on what it needs (not checked): ${s.compatibility}`);
  }
  const asks = Object.entries(requestedScopes(p));
  if (asks.length && !draft) {
    const ok = approval(c.db, p.name);
    const pending = Object.keys(unapproved(c.db, p)).length > 0;
    lines.push(
      `Access: ${asks.map(([id, x]) => scopeWords(id, x)).join(", ")} (${pending ? `not approved: radar plugin approve ${p.name}` : `approved by ${ok?.by.replace(/^human:/, "") ?? "you"}`})`,
    );
  } else if (asks.length) lines.push(`Access it will ask for: ${asks.map(([id, x]) => scopeWords(id, x)).join(", ")}`);
  if (p.roles.length) lines.push(`Roles: ${p.roles.map((x) => x.name).join(", ")}`);
  if (p.servers.length) lines.push(`MCP servers: ${p.servers.map((x) => x.name).join(", ")}`);
  if (p.bin.length) {
    lines.push(`Commands on an agent's PATH: ${p.bin.join(", ")}`);
    const owners = binOwners(c.home.root);
    for (const cmd of p.bin) {
      const owner = owners.get(cmd);
      if (owner && owner !== p.name)
        lines.push(
          `  ! ${cmd} is also ${owner}'s, and agents' PATH has ${owner}'s: radar plugin run ${p.name} ${cmd} still runs this one. A command named after the plugin (bin/${p.name}, with ${cmd} as its subcommand) never clashes.`,
        );
    }
  }
  const todo = actionLines(r);
  if (todo.length) lines.push("What to do:", ...todo.map((l) => `  ${l}`));
  if (r.steps.length)
    lines.push(
      "radar plugin install runs, in order:",
      ...r.steps.map((s) => `  ${s.system ? "[--programs] " : ""}${s.argv.join(" ")}${s.system ? "" : `   (in ${s.cwd})`}`),
    );
  return lines.join("\n");
}

export const listCommand = defineCommand({
  name: "plugin list",
  aliases: ["plugin ls"],
  help: "radar plugin list [--harness h] [--json]   every plugin: built-in, added, or made by Radar, and whether each is ready here",
  flags: ["harness", "json"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const all = readAll(c.home);
    const ctx = where(c, flag(a, "harness"));
    const checks: (PluginCheck & {
      kind: string;
      version: string | null;
      description: string;
      origin: string;
      overrides: boolean;
      enabled: boolean;
    })[] = all.plugins.map((p) => ({
      ...checkPlugin(ctx, p),
      kind: p.kind,
      version: p.version,
      description: p.description,
      origin: p.origin,
      overrides: p.overrides,
      enabled: p.enabled,
    }));
    if (bool(a, "json")) return out(JSON.stringify(checks, null, 2));
    if (!checks.length && !all.duplicates.length)
      return out(
        "No plugins. Add one: radar plugin add <folder | git URL | marketplace> [<plugin>], or put its folder in ~/.radar/plugins/.",
      );
    const w = Math.max(...checks.map((x) => x.plugin.length), 6);
    const tag = (x: (typeof checks)[number]) => (x.overrides ? `${x.origin}*` : x.origin);
    const o = Math.max(...checks.map((x) => tag(x).length), 5);
    return out(
      [
        ...checks.map(
          (x) =>
            `${x.enabled ? MARK[x.status] : "○"} ${x.plugin.padEnd(w)}  ${tag(x).padEnd(o)}  ${(x.enabled ? x.status : "off").padEnd(11)}  ${x.skills.length} skill${x.skills.length === 1 ? "" : "s"}  ${x.description}${x.enabled && nextStep(x) ? `\n  ${" ".repeat(w)}  → ${nextStep(x)}` : ""}`,
        ),
        ...(checks.some((x) => x.overrides) ? ["", "* in place of the built-in plugin of its name"] : []),
        ...all.duplicates.map((d) => `✗ ${d.name.padEnd(w)}  passed over: another plugin is called ${d.name} (${d.root})`),
        "",
        "radar plugin check <name> says what each needs and how to get it.",
      ].join("\n"),
    );
  },
});

/** A draft of Radar's, read where it's being written. */
function readDraft(c: Ctx, name: string) {
  const p = readPlugin(c.home, draftDir(c.home, name), "made by Radar");
  if (!p) throw new UsageError(`no draft ${name} in ${draftDir(c.home, name)} (radar plugin draft ${name} --description "…")`);
  return p;
}

export const checkCommand = defineCommand({
  name: "plugin check",
  help: "radar plugin check <name> [--draft] [--harness h] [--json]   one plugin: its manifest, what it and each skill needs, and what would make it ready (--draft: Radar's draft of it)",
  flags: ["harness", "json", "draft"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const draft = bool(a, "draft");
    if (bool(a, "json")) {
      const p = draft ? readDraft(c, name) : findPlugin(c.home, name);
      if (!p) throw new UsageError(`no plugin ${name} (radar plugin list)`);
      return out(JSON.stringify({ ...checkPlugin(where(c, flag(a, "harness")), p), problems: p.problems }, null, 2));
    }
    return out(checkText(c, name, flag(a, "harness"), draft));
  },
});
