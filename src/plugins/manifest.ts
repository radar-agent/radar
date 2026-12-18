// A plugin's manifest: Claude Code's `.claude-plugin/plugin.json` (or Codex's `.codex-plugin/plugin.json`), whose fields
// keep their meaning, plus what none of the formats says, under `metadata.radar` (docs/plans/plugins.md). Reading one
// never fails: what's wrong comes back as problems, an error where the plugin can't be used as written and a warning
// where Radar reads it anyway.
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import { ABILITIES } from "../harness/harness.ts";
import { scheduleProblem } from "../lib/schedule.ts";
import { validRange } from "./semver.ts";

export type Problem = { level: "error" | "warning"; where: string; says: string };

const Str = Type.String();
const StrList = Type.Array(Str);
const Paths = Type.Union([Str, StrList]);

/** A program on PATH a plugin runs: its version read from `versionFrom`'s output, an extra `check` that must exit 0,
 *  and how to install it per package manager (`{ "brew": "ffmpeg", "apt": "ffmpeg" }`). */
export const Program = Type.Object({
  name: Str,
  version: Type.Optional(Str),
  versionFrom: Type.Optional(StrList),
  check: Type.Optional(StrList),
  checkSays: Type.Optional(Str),
  install: Type.Optional(Type.Record(Str, Str)),
});
export type Program = Static<typeof Program>;

/** A step run once into the data folder; `done` is a path in it that exists once the step has run. */
export const SetupStep = Type.Object({
  run: Type.Array(Str, { minItems: 1 }),
  done: Str,
  env: Type.Optional(Type.Record(Str, Str)),
  title: Type.Optional(Str),
});
export type SetupStep = Static<typeof SetupStep>;

export const PLATFORMS = ["darwin", "linux", "win32"] as const;

/** What a plugin, or one of its skills, needs. Named after MCP Bundles' fields where one exists. */
const NeedsFields = {
  compatibility: Type.Optional(
    Type.Object({
      platforms: Type.Optional(Type.Array(Type.Union(PLATFORMS.map((p) => Type.Literal(p))))),
      runtimes: Type.Optional(Type.Record(Str, Str)),
    }),
  ),
  programs: Type.Optional(Type.Array(Program)),
  setup: Type.Optional(Type.Array(SetupStep)),
  env: Type.Optional(Type.Record(Str, Str)),
  harness: Type.Optional(Type.Array(Type.Union(ABILITIES.map((a) => Type.Literal(a))))),
  services: Type.Optional(Type.Record(Str, Type.Union([Type.Literal("read"), Type.Literal("write")]))),
  attended: Type.Optional(Type.Boolean()),
  outputs: Type.Optional(StrList),
};
export const Needs = Type.Object(NeedsFields);
export type Needs = Static<typeof Needs>;

/** Work on a schedule: a ticket for `skill`, with `brief`, for an agent; or `run`, one of the plugin's commands (as for
 *  `radar plugin run <plugin> …`), run by Radar itself with no agent. Due when `every` is a duration (`7d`, `12h`),
 *  `day`, `weekday`, `week` or a day's name (`friday`); `at` a time of day (`15:00`); `cron` the five fields
 *  (`10 17 * * 1-5`). Times are in Radar's time zone (src/lib/schedule.ts). */
export const Job = Type.Object({
  name: Str,
  skill: Type.Optional(Str),
  brief: Type.Optional(Str),
  run: Type.Optional(Type.Union([Str, Type.Array(Str, { minItems: 1 })])),
  title: Type.Optional(Str),
  every: Type.Optional(Str),
  at: Type.Optional(Str),
  cron: Type.Optional(Str),
  role: Type.Optional(Str),
  repo: Type.Optional(Str),
  priority: Type.Optional(Type.Integer({ minimum: 0, maximum: 4 })),
});
export type Job = Static<typeof Job>;

/** A page a plugin shows in Radar's web UI: `file` is its HTML, in the plugin or its data folder
 *  (`${CLAUDE_PLUGIN_DATA}/site/index.html`), and what's beside it is served with it. `refresh` is one of its commands
 *  that builds the page again. */
export const Page = Type.Object({
  name: Type.String({ pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }),
  title: Str,
  file: Str,
  description: Type.Optional(Str),
  refresh: Type.Optional(Str),
});
export type Page = Static<typeof Page>;

/** What a plugin is, for browsing: one of these in `metadata.radar.category`. */
export const CATEGORIES = ["reports", "dashboards", "writing", "integrations", "development", "operations", "other"] as const;
export const IMAGE_TYPES = [".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif"];

/** How a plugin presents itself in a listing (the Plugins page, a marketplace): what Claude Code's fields don't say. */
const ListingFields = {
  displayName: Type.Optional(Str),
  /** One line: what it does, for a card. `description` is the longer account. */
  tagline: Type.Optional(Str),
  /** A file in the plugin (SVG or PNG); `icon.svg` at its root is found without saying. */
  icon: Type.Optional(Str),
  /** Its accent, as CSS (`#21cc76`). */
  color: Type.Optional(Str),
  category: Type.Optional(Str),
  /** What it's for, a line each. */
  useFor: Type.Optional(StrList),
  /** What to ask Radar, or commands to run, to use it. */
  examples: Type.Optional(StrList),
  /** Files in the plugin (images). */
  screenshots: Type.Optional(StrList),
  /** More places to read about it: `{ "docs": "https://…", "issues": "https://…" }`. */
  links: Type.Optional(Type.Record(Str, Str)),
  /** In words: what it reads, what it sends and where. */
  privacy: Type.Optional(Str),
};

const SLUG = Type.String({ pattern: "^[a-z][a-z0-9-]*$" });
const NodePort = Type.Object({
  name: SLUG,
  type: Type.Optional(Str),
  about: Str,
  required: Type.Optional(Type.Boolean()),
  sensitive: Type.Optional(Type.Boolean()),
});

/** A node type a plugin adds to workflows (`<plugin>/<name>@<version>`), run outside Radar: a command (`run`, as
 *  `radar plugin run` finds it) that reads `{params, inputs, run}` as JSON on stdin and ends by an outcome (its last
 *  line `{"outcome": …, "outputs": {…}}`, or exit 0 for `done`); or one of the plugin's roles (`role`) as an agent's
 *  ticket. `params` is a JSON Schema of an object. */
export const NodeDef = Type.Object({
  name: SLUG,
  version: Type.Optional(Type.Integer({ minimum: 1 })),
  title: Str,
  summary: Str,
  use: Str,
  avoid: Type.Optional(Str),
  category: Type.Optional(Str),
  keywords: Type.Optional(StrList),
  run: Type.Optional(Type.Union([Str, Type.Array(Str, { minItems: 1 })])),
  role: Type.Optional(Str),
  params: Type.Optional(Type.Record(Str, Type.Unknown())),
  inputs: Type.Optional(Type.Array(NodePort)),
  outputs: Type.Optional(Type.Array(NodePort)),
  outcomes: Type.Optional(Type.Array(Type.Object({ name: SLUG, about: Str, error: Type.Optional(Type.Boolean()) }))),
  effects: Type.Optional(Type.Array(Type.Union(["pure", "reads", "writes", "external", "spends"].map((e) => Type.Literal(e))))),
  timeout: Type.Optional(Type.String({ pattern: "^\\d+[mhdw]$" })),
  examples: Type.Optional(Type.Array(Type.Object({ about: Str, node: Type.Record(Str, Type.Unknown()) }))),
});
export type NodeDef = Static<typeof NodeDef>;

export const RadarMeta = Type.Object({
  ...NeedsFields,
  ...ListingFields,
  skills: Type.Optional(Type.Record(Str, Needs)),
  jobs: Type.Optional(Type.Array(Job)),
  pages: Type.Optional(Type.Array(Page)),
  nodes: Type.Optional(Type.Array(NodeDef)),
});
export type RadarMeta = Static<typeof RadarMeta>;

export const USER_CONFIG_TYPES = ["string", "number", "boolean", "directory", "file"] as const;
export const UserConfigEntry = Type.Object({
  type: Type.Union(USER_CONFIG_TYPES.map((t) => Type.Literal(t))),
  title: Type.Optional(Str),
  description: Type.Optional(Str),
  required: Type.Optional(Type.Boolean()),
  default: Type.Optional(Type.Union([Str, Type.Number(), Type.Boolean()])),
  sensitive: Type.Optional(Type.Boolean()),
  multiple: Type.Optional(Type.Boolean()),
  min: Type.Optional(Type.Number()),
  max: Type.Optional(Type.Number()),
});
export type UserConfigEntry = Static<typeof UserConfigEntry>;

const Person = Type.Union([Str, Type.Object({ name: Str, email: Type.Optional(Str), url: Type.Optional(Str) })]);
const Dependency = Type.Union([Str, Type.Object({ name: Str, version: Type.Optional(Str), marketplace: Type.Optional(Str) })]);

/** Claude Code's plugin.json, the fields Radar reads; Codex's has the same core. Only `name` is required. */
export const PluginJson = Type.Object({
  name: Str,
  version: Type.Optional(Str),
  description: Type.Optional(Str),
  author: Type.Optional(Person),
  homepage: Type.Optional(Str),
  repository: Type.Optional(Type.Union([Str, Type.Object({ url: Str })])),
  license: Type.Optional(Str),
  keywords: Type.Optional(StrList),
  skills: Type.Optional(Paths),
  agents: Type.Optional(Paths),
  commands: Type.Optional(Paths),
  hooks: Type.Optional(Type.Union([Paths, Type.Record(Str, Type.Unknown())])),
  mcpServers: Type.Optional(Type.Union([Str, Type.Record(Str, Type.Unknown())])),
  outputStyles: Type.Optional(Paths),
  lspServers: Type.Optional(Type.Union([Str, Type.Record(Str, Type.Unknown())])),
  userConfig: Type.Optional(Type.Record(Str, UserConfigEntry)),
  dependencies: Type.Optional(Type.Array(Dependency)),
  engines: Type.Optional(Type.Record(Str, Str)),
  network: Type.Optional(Type.Object({ hosts: Type.Optional(StrList) })),
  metadata: Type.Optional(Type.Record(Str, Type.Unknown())),
  // Codex's own.
  apps: Type.Optional(Type.Unknown()),
  interface: Type.Optional(Type.Unknown()),
});
export type PluginJson = Static<typeof PluginJson>;

/** The keys Claude Code knows at the top of a plugin.json: another is stripped there, so it's a warning here. */
const KNOWN = new Set(Object.keys(PluginJson.properties));

/** A plugin's name: lowercase words and dashes, as Claude Code's (it names the plugin's skills: `<name>:<skill>`). */
export const PLUGIN_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type Manifest = { json: PluginJson; radar: RadarMeta; problems: Problem[] };

const errorsOf = (schema: TSchema, v: unknown, where: string, prefix = ""): Problem[] =>
  [...Value.Errors(schema, v)].slice(0, 8).map((e) => ({
    level: "error" as const,
    where,
    says: `${prefix}${e.instancePath || "/"} ${e.message}`,
  }));

/** Reads a manifest's text. `fallbackName`: the folder's name, for a plugin whose manifest has none or doesn't parse. */
export function readManifest(text: string | null, where: string, fallbackName: string): Manifest {
  const problems: Problem[] = [];
  let raw: unknown = {};
  if (text !== null) {
    try {
      raw = JSON.parse(text);
    } catch (e) {
      problems.push({ level: "error", where, says: `isn't JSON: ${(e as Error).message}` });
    }
  }
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (text !== null && !("name" in obj)) problems.push({ level: "error", where, says: "has no name (Claude Code requires one)" });
  for (const k of Object.keys(obj))
    if (!KNOWN.has(k))
      problems.push({
        level: "warning",
        where,
        says: `${k} isn't a plugin.json field: Claude Code drops it (Radar's own go in metadata.radar)`,
      });
  const json = { ...obj, name: typeof obj.name === "string" ? obj.name : fallbackName } as PluginJson;
  const known = Object.fromEntries(Object.entries(json).filter(([k]) => KNOWN.has(k)));
  if (text !== null) problems.push(...errorsOf(PluginJson, known, where));
  if (!PLUGIN_NAME.test(json.name))
    problems.push({ level: "error", where, says: `name ${JSON.stringify(json.name)} isn't lowercase words and dashes (demo-video)` });
  for (const [k, v] of Object.entries(json.engines ?? {}))
    if (!validRange(v)) problems.push({ level: "error", where, says: `engines.${k}: can't read the range ${JSON.stringify(v)}` });
  const meta = json.metadata && typeof json.metadata === "object" ? (json.metadata as Record<string, unknown>).radar : undefined;
  let radar: RadarMeta = {};
  if (meta !== undefined) {
    if (Value.Check(RadarMeta, meta)) radar = meta;
    else {
      problems.push(...errorsOf(RadarMeta, meta, where, "metadata.radar"));
      // Keep what reads, so a typo in one field doesn't hide the rest.
      if (meta && typeof meta === "object")
        radar = Object.fromEntries(
          Object.entries(meta as Record<string, unknown>).filter(([k, v]) => {
            const field = (RadarMeta.properties as unknown as Record<string, TSchema>)[k];
            return field ? Value.Check(field, v) : false;
          }),
        ) as RadarMeta;
    }
  }
  problems.push(...needsProblems(radar, where, "metadata.radar"));
  for (const [skill, n] of Object.entries(radar.skills ?? {})) problems.push(...needsProblems(n, where, `metadata.radar.skills.${skill}`));
  for (const j of radar.jobs ?? []) problems.push(...jobProblems(j, where));
  for (const n of radar.nodes ?? []) problems.push(...nodeProblems(n, where));
  return { json, radar, problems };
}

/** What's wrong with a set of needs that the schema can't say. */
function needsProblems(n: Needs, where: string, at: string): Problem[] {
  const out: Problem[] = [];
  for (const [rt, range] of Object.entries(n.compatibility?.runtimes ?? {}))
    if (!validRange(range))
      out.push({ level: "error", where, says: `${at}.compatibility.runtimes.${rt}: can't read the range ${JSON.stringify(range)}` });
  for (const p of n.programs ?? []) {
    if (p.version && !validRange(p.version))
      out.push({ level: "error", where, says: `${at}.programs ${p.name}: can't read the range ${JSON.stringify(p.version)}` });
    if (p.version && !p.versionFrom)
      out.push({ level: "warning", where, says: `${at}.programs ${p.name}: a version without versionFrom isn't checked` });
  }
  for (const s of n.setup ?? [])
    if (s.done.startsWith("/") || s.done.split("/").includes(".."))
      out.push({ level: "error", where, says: `${at}.setup: done (${s.done}) is a path inside the data folder` });
  return out;
}

/** What's wrong with a job's schedule. */
function jobProblems(j: Job, where: string): Problem[] {
  const why = scheduleProblem(j);
  return why ? [{ level: "error", where, says: `metadata.radar.jobs ${j.name}: ${why}` }] : [];
}

/** What's wrong with a node type a plugin adds that the schema can't say. */
function nodeProblems(n: NodeDef, where: string): Problem[] {
  const at = `metadata.radar.nodes ${n.name}`;
  const out: Problem[] = [];
  if (!n.run === !n.role) out.push({ level: "error", where, says: `${at}: give run (a command) or role (one of its roles), one of them` });
  if (n.run && !n.timeout) out.push({ level: "warning", where, says: `${at}: no timeout, so it gets 30m` });
  if ((n.outcomes ?? []).some((o) => o.name === "failed"))
    out.push({ level: "error", where, says: `${at}: failed is what a command that exits otherwise ends by; name the outcome` });
  if (n.params && n.params.type !== "object") out.push({ level: "error", where, says: `${at}: params is a JSON Schema of an object` });
  return out;
}

/** The needs of one skill of a plugin: the plugin's own, then the skill's (`metadata.radar.skills.<name>`) added. */
export function needsOf(radar: RadarMeta, skill?: string): Needs {
  const own = skill ? radar.skills?.[skill] : undefined;
  const base: Needs = {
    ...(radar.compatibility ? { compatibility: radar.compatibility } : {}),
    ...(radar.programs ? { programs: radar.programs } : {}),
    ...(radar.setup ? { setup: radar.setup } : {}),
    ...(radar.env ? { env: radar.env } : {}),
    ...(radar.harness ? { harness: radar.harness } : {}),
    ...(radar.services ? { services: radar.services } : {}),
    ...(radar.attended !== undefined ? { attended: radar.attended } : {}),
    ...(radar.outputs ? { outputs: radar.outputs } : {}),
  };
  if (!own) return base;
  const platforms = own.compatibility?.platforms ?? base.compatibility?.platforms;
  const runtimes = { ...base.compatibility?.runtimes, ...own.compatibility?.runtimes };
  return {
    ...(platforms || Object.keys(runtimes).length
      ? { compatibility: { ...(platforms ? { platforms } : {}), ...(Object.keys(runtimes).length ? { runtimes } : {}) } }
      : {}),
    programs: [...(base.programs ?? []), ...(own.programs ?? [])],
    setup: [...(base.setup ?? []), ...(own.setup ?? [])],
    env: { ...base.env, ...own.env },
    harness: [...new Set([...(base.harness ?? []), ...(own.harness ?? [])])],
    services: { ...base.services, ...own.services },
    attended: Boolean(base.attended || own.attended),
    ...((own.outputs ?? base.outputs) ? { outputs: own.outputs ?? base.outputs } : {}),
  };
}

/** Agent Skills' rules for a SKILL.md's frontmatter (agentskills.io). `folder`: the skill's folder name. */
export function skillProblems(data: Record<string, unknown>, folder: string, where: string, hasFrontmatter: boolean): Problem[] {
  const out: Problem[] = [];
  if (!hasFrontmatter) {
    out.push({ level: "error", where, says: "has no frontmatter (---, name, description, ---)" });
    return out;
  }
  const name = data.name === undefined ? undefined : String(data.name);
  if (name === undefined) out.push({ level: "warning", where, says: `has no name: Radar takes its folder's (${folder})` });
  else {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64)
      out.push({ level: "warning", where, says: `name ${JSON.stringify(name)} isn't 1 to 64 lowercase letters, digits and single dashes` });
    if (name !== folder)
      out.push({ level: "warning", where, says: `name ${name} isn't its folder's (${folder}): Radar uses the folder's` });
  }
  const description = String(data.description ?? "").trim();
  if (!description) out.push({ level: "error", where, says: "has no description: it's how an agent knows when to use it" });
  else if (description.length > 1024)
    out.push({ level: "warning", where, says: `description is ${description.length} characters (at most 1024)` });
  if (String(data.compatibility ?? "").length > 500) out.push({ level: "warning", where, says: "compatibility is over 500 characters" });
  return out;
}
