// Whether a plugin, and each of its skills, can run here: one checker per kind of requirement (platforms, runtimes,
// programs, setup steps, packages, settings, harness abilities, services, other plugins, Radar's version), each saying
// ready, installable (what's missing Radar can install, each step listed) or unavailable (what's missing and how to get
// it). A new kind of requirement is a checker added here, not a change to the rest.

import { accessSync, constants, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Ability } from "../harness/harness.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { RADAR_VERSION } from "../lib/version.ts";
import { type Needs, needsOf, type Program, type SetupStep } from "./manifest.ts";
import { dataDir, type Plugin, type PluginServer } from "./plugins.ts";
import { scopeWords } from "./scopes.ts";
import { satisfies, versionIn } from "./semver.ts";

export type Status = "ready" | "installable" | "unavailable";
const RANK: Record<Status, number> = { ready: 0, installable: 1, unavailable: 2 };
export const worst = (xs: Status[]): Status => xs.reduce<Status>((a, b) => (RANK[b] > RANK[a] ? b : a), "ready");

/** Something Radar runs to install what's missing. `system`: it installs a program for the whole machine (brew, apt),
 *  so it runs only with the person's OK; everything else writes only into the plugin's data folder. */
export type Step = {
  title: string;
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  system?: boolean;
  /** Files copied into `cwd` before it runs (a package manifest and its lockfile). */
  copy?: string[];
  /** Written to `<cwd>/.radar-<kind>-installed` when it succeeds: what it installed from. */
  stamp?: { kind: string; value: string };
  /** A path under `cwd` that must exist once it has run (a setup step's `done`). */
  done?: string;
};

export type Finding = { kind: string; what: string; status: Status; fix?: string; step?: Step };

/** What a check knows of where it runs. */
export type CheckCtx = {
  home: Home;
  /** The environment programs are looked up and run in (PATH). */
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** The harnesses to check abilities against, and whether the run is interactive (the harness's own UI). Empty: every
   *  harness Radar knows that's installed. */
  harnesses: { name: string; label: string; has: (a: Ability) => boolean }[];
  /** A connected service and the access agents have to it, or null when it isn't connected. */
  service: (id: string) => { access: "read" | "write" } | null;
  /** Whether a setting of the plugin's has a value (userConfig). */
  setting: (plugin: string, key: string) => boolean;
  /** Whether a plugin of this name is installed. */
  installed: (name: string) => boolean;
  /** The services the plugin asks for that the person hasn't approved (src/plugins/scopes.ts). */
  unapproved: (p: Plugin) => Record<string, "read" | "write">;
};

/** The first file named `program` on PATH that can be run, or null. */
export function which(program: string, env: NodeJS.ProcessEnv): string | null {
  if (program.includes("/")) return existsSync(program) ? program : null;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, program);
    try {
      accessSync(p, constants.X_OK);
      if (statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

/** The package managers Radar can install a program with, best first for this platform. */
const MANAGERS: { id: string; on: NodeJS.Platform[]; argv: (pkg: string) => string[]; upgrade: (pkg: string) => string[] }[] = [
  { id: "brew", on: ["darwin", "linux"], argv: (p) => ["brew", "install", p], upgrade: (p) => ["brew", "upgrade", p] },
  {
    id: "apt",
    on: ["linux"],
    argv: (p) => ["sudo", "apt-get", "install", "-y", p],
    upgrade: (p) => ["sudo", "apt-get", "install", "--only-upgrade", "-y", p],
  },
  { id: "dnf", on: ["linux"], argv: (p) => ["sudo", "dnf", "install", "-y", p], upgrade: (p) => ["sudo", "dnf", "upgrade", "-y", p] },
  { id: "winget", on: ["win32"], argv: (p) => ["winget", "install", p], upgrade: (p) => ["winget", "upgrade", p] },
];

/** How `p` installs here (or, when an older one is there, upgrades): the first package manager it names that this
 *  machine has. */
function installFor(c: CheckCtx, p: Program, upgrade = false): { argv: string[]; manager: string } | null {
  for (const m of MANAGERS) {
    const pkg = p.install?.[m.id];
    if (!pkg || !m.on.includes(c.platform)) continue;
    if (which(m.id === "apt" ? "apt-get" : m.id, c.env)) return { argv: upgrade ? m.upgrade(pkg) : m.argv(pkg), manager: m.id };
  }
  return null;
}

const howTo = (p: Program) =>
  p.install && Object.keys(p.install).length
    ? Object.entries(p.install)
        .map(([m, pkg]) => `${m}: ${pkg}`)
        .join(", ")
    : "install it yourself";

/** One program: on PATH, in range, and passing its own check. */
function program(c: CheckCtx, p: Program, plugin: Plugin): Finding {
  const kind = "program";
  const where = which(p.name, c.env);
  const missing = (what: string, upgrade = false): Finding => {
    const fix = installFor(c, p, upgrade);
    return fix
      ? {
          kind,
          what,
          status: "installable",
          fix: `${fix.argv.join(" ")} (with your OK)`,
          step: {
            title: `${upgrade ? "upgrade" : "install"} ${p.name} with ${fix.manager}`,
            argv: fix.argv,
            cwd: c.home.root,
            system: true,
          },
        }
      : { kind, what, status: "unavailable", fix: upgrade ? `upgrade it yourself (${howTo(p)})` : howTo(p) };
  };
  if (!where) return missing(`${p.name} isn't on PATH`);
  if (p.version && p.versionFrom?.length) {
    const r = run(p.versionFrom[0] as string, p.versionFrom.slice(1), { env: c.env, timeoutMs: 15_000 });
    const v = versionIn(`${r.stdout}\n${r.stderr}`);
    if (!v)
      return { kind, what: `${p.name}: can't read its version from ${p.versionFrom.join(" ")}`, status: "unavailable", fix: howTo(p) };
    if (!satisfies(v, p.version)) return missing(`${p.name} is ${v.join(".")}, it needs ${p.version}`, true);
  }
  if (p.check?.length) {
    const r = run(p.check[0] as string, p.check.slice(1), { env: { ...c.env, ...rootEnv(c.home, plugin) }, timeoutMs: 15_000 });
    if (!r.ok)
      return { kind, what: p.checkSays ?? `${p.name} fails its check (${p.check.join(" ")})`, status: "unavailable", fix: howTo(p) };
  }
  return { kind, what: `${p.name}${p.version ? ` ${p.version}` : ""}`, status: "ready" };
}

/** The two folders Radar sets for every plugin, as Claude Code does. */
export const rootEnv = (home: Home, p: Pick<Plugin, "name" | "root">): Record<string, string> => ({
  CLAUDE_PLUGIN_ROOT: p.root,
  CLAUDE_PLUGIN_DATA: dataDir(home, p.name),
});

/** Fills `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${user_config.KEY}` and `${VAR}` from `vars`. A setting
 *  that isn't set is empty; any other name Radar doesn't know is left as written. */
export function expand(text: string, vars: Record<string, string | undefined>): string {
  return text.replace(/\$\{([\w.]+)\}/g, (all, k: string) => vars[k] ?? (k.startsWith("user_config.") ? "" : all));
}

/** Why a plugin's MCP server can't be given to an agent, or null. */
export function serverProblem(s: PluginServer): string | null {
  if (typeof s.def.command === "string") return null;
  if (typeof s.def.url !== "string") return `${s.local} has neither a command nor a url`;
  if (s.def.headers && Object.keys(s.def.headers as object).length)
    return `${s.local} signs in with headers, which Radar doesn't take from a plugin yet`;
  return null;
}

const RUNTIMES: Record<string, { argv: string[][]; install: Program["install"] }> = {
  python: {
    argv: [
      ["python3", "--version"],
      ["python", "--version"],
    ],
    install: { brew: "python", apt: "python3" },
  },
  node: { argv: [["node", "--version"]], install: { brew: "node", apt: "nodejs" } },
};

/** The checkers of one skill's needs (or the plugin's own). */
const NEEDS: { kind: string; check: (c: CheckCtx, n: Needs, p: Plugin) => Finding[] }[] = [
  {
    kind: "platform",
    check: (c, n) => {
      const ps = n.compatibility?.platforms;
      if (!ps?.length) return [];
      return [
        ps.includes(c.platform as (typeof ps)[number])
          ? { kind: "platform", what: c.platform, status: "ready" }
          : { kind: "platform", what: `runs on ${ps.join(", ")}, not ${c.platform}`, status: "unavailable", fix: "another machine" },
      ];
    },
  },
  {
    kind: "runtime",
    check: (c, n, p) =>
      Object.entries(n.compatibility?.runtimes ?? {}).map(([rt, range]): Finding => {
        const known = RUNTIMES[rt];
        if (!known) return { kind: "runtime", what: `${rt} ${range}: Radar can't check this runtime`, status: "unavailable" };
        const argv = known.argv.find((a) => which(a[0] as string, c.env)) ?? (known.argv[0] as string[]);
        const f = program(
          c,
          { name: argv[0] as string, version: range, versionFrom: argv, ...(known.install ? { install: known.install } : {}) },
          p,
        );
        return { ...f, kind: "runtime" };
      }),
  },
  { kind: "program", check: (c, n, p) => (n.programs ?? []).map((x) => program(c, x, p)) },
  {
    kind: "setup",
    check: (c, n, p) =>
      (n.setup ?? []).map((s: SetupStep): Finding => {
        const data = dataDir(c.home, p.name);
        const vars = { ...rootEnv(c.home, p) };
        const title = s.title ?? s.run.map((a) => expand(a, vars)).join(" ");
        return existsSync(join(data, s.done))
          ? { kind: "setup", what: title, status: "ready" }
          : {
              kind: "setup",
              what: `${title} (once, into its data folder)`,
              status: "installable",
              step: {
                title,
                argv: s.run.map((a) => expand(a, vars)),
                cwd: data,
                env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, expand(v, vars)])),
                done: s.done,
              },
            };
      }),
  },
  {
    kind: "harness",
    check: (c, n) =>
      (n.harness ?? []).map((a): Finding => {
        const with_ = c.harnesses.filter((h) => h.has(a));
        return with_.length
          ? { kind: "harness", what: `${a} (${with_.map((h) => h.label).join(", ")})`, status: "ready" }
          : {
              kind: "harness",
              what: `needs ${a}, which ${c.harnesses.length ? c.harnesses.map((h) => h.label).join(", ") : "no installed harness"} can't give`,
              status: "unavailable",
              fix: `a harness with ${a} (radar models)`,
            };
      }),
  },
  {
    kind: "service",
    check: (c, n) =>
      Object.entries(n.services ?? {}).map(([id, access]): Finding => {
        const s = c.service(id);
        if (!s)
          return {
            kind: "service",
            what: `${id} isn't connected`,
            status: "unavailable",
            fix: `the person connects it: radar connect ${id}`,
          };
        if (access === "write" && s.access === "read")
          return {
            kind: "service",
            what: `${id} is read-only for agents, it needs to write`,
            status: "unavailable",
            fix: `the person allows changes: radar services set ${id} --access full`,
          };
        return { kind: "service", what: `${id} (${access})`, status: "ready" };
      }),
  },
];

/** The checkers of a whole plugin: what it installs into its data folder, its settings, the plugins it needs, Radar's
 *  version. */
const PLUGIN: { kind: string; check: (c: CheckCtx, p: Plugin) => Finding[] }[] = [
  {
    kind: "access",
    check: (c, p) => {
      const ask = Object.entries(c.unapproved(p));
      if (!ask.length) return [];
      const words = ask.map(([id, a]) => scopeWords(id, a)).join(", ");
      return [
        {
          kind: "access",
          what: `asks to ${words}, which you haven't approved`,
          status: "unavailable",
          fix: `the person approves what it may use: radar plugin approve ${p.name}`,
        },
      ];
    },
  },
  {
    kind: "radar",
    check: (_c, p) => {
      const range = p.manifest.json.engines?.radar;
      if (!range) return [];
      return [
        satisfies(RADAR_VERSION, range)
          ? { kind: "radar", what: `Radar ${range}`, status: "ready" }
          : { kind: "radar", what: `needs Radar ${range}; this is ${RADAR_VERSION}`, status: "unavailable", fix: "update Radar" },
      ];
    },
  },
  {
    kind: "node",
    check: (c, p) => {
      if (!existsSync(join(p.root, "package.json"))) return [];
      const lock = NODE_LOCKS.find((l) => existsSync(join(p.root, l.file)));
      const data = dataDir(c.home, p.name);
      if (stampOk(data, "node", nodeStamp(p))) return [{ kind: "node", what: "its Node packages", status: "ready" }];
      const tool = lock?.tool ?? "npm";
      if (!which(tool, c.env))
        return [{ kind: "node", what: `its Node packages need ${tool}`, status: "unavailable", fix: `install ${tool}` }];
      return [
        {
          kind: "node",
          what: `its Node packages${lock ? ` (${lock.file})` : ", without a lockfile (versions aren't pinned)"}, into its data folder`,
          status: "installable",
          step: {
            title: "install its Node packages",
            argv: lock ? lock.argv : ["npm", "install", "--ignore-scripts"],
            cwd: data,
            copy: [join(p.root, "package.json"), ...(lock ? [join(p.root, lock.file)] : [])],
            stamp: { kind: "node", value: nodeStamp(p) },
          },
        },
      ];
    },
  },
  {
    kind: "python",
    check: (c, p) => {
      if (!existsSync(join(p.root, "pyproject.toml"))) return [];
      const data = dataDir(c.home, p.name);
      if (stampOk(data, "python", pythonStamp(p))) return [{ kind: "python", what: "its Python packages", status: "ready" }];
      if (!which("uv", c.env)) {
        const uv = program(c, { name: "uv", install: { brew: "uv" } }, p);
        return [
          {
            ...uv,
            kind: "python",
            what: `its Python packages need uv: ${uv.what}`,
            status: uv.status === "ready" ? "installable" : uv.status,
          },
        ];
      }
      const locked = existsSync(join(p.root, "uv.lock"));
      return [
        {
          kind: "python",
          what: `its Python packages${locked ? " (uv.lock)" : ", without uv.lock (versions aren't pinned)"}, into its data folder`,
          status: "installable",
          step: {
            title: "install its Python packages",
            argv: ["uv", "sync", "--project", p.root, ...(locked ? ["--frozen"] : []), "--no-install-project"],
            cwd: data,
            env: { UV_PROJECT_ENVIRONMENT: join(data, ".venv") },
            stamp: { kind: "python", value: pythonStamp(p) },
          },
        },
      ];
    },
  },
  {
    kind: "setting",
    check: (c, p) =>
      Object.entries(p.manifest.json.userConfig ?? {})
        .filter(([, e]) => e.required && e.default === undefined)
        .map(
          ([k, e]): Finding =>
            c.setting(p.name, k)
              ? { kind: "setting", what: e.title ?? k, status: "ready" }
              : {
                  kind: "setting",
                  what: `${e.title ?? k} isn't set`,
                  status: "unavailable",
                  fix: `the person sets it: radar plugin config ${p.name} ${k}${e.sensitive ? " (it asks for the value)" : "=<value>"}`,
                },
        ),
  },
  {
    kind: "plugin",
    check: (c, p) =>
      (p.manifest.json.dependencies ?? []).map((d): Finding => {
        const name = typeof d === "string" ? d : d.name;
        return c.installed(name)
          ? { kind: "plugin", what: name, status: "ready" }
          : {
              kind: "plugin",
              what: `needs the ${name} plugin`,
              status: "unavailable",
              fix: `the person adds it: radar plugin add <its source> ${name}`,
            };
      }),
  },
  {
    kind: "mcp-server",
    check: (_c, p) =>
      p.servers.flatMap((s): Finding[] => {
        const why = serverProblem(s);
        return why ? [{ kind: "mcp-server", what: `its MCP server ${why}`, status: "unavailable", fix: "radar mcp add" }] : [];
      }),
  },
  {
    kind: "mcp",
    check: (c, p) =>
      p.servers.length
        ? [
            c.harnesses.some((h) => h.has("mcp"))
              ? { kind: "mcp", what: `its MCP servers (${p.servers.map((s) => s.local).join(", ")})`, status: "ready" }
              : {
                  kind: "mcp",
                  what: `its MCP servers need a harness that takes them`,
                  status: "unavailable",
                  fix: "a harness with MCP (radar models)",
                },
          ]
        : [],
  },
];

const NODE_LOCKS: { file: string; tool: string; argv: string[] }[] = [
  { file: "package-lock.json", tool: "npm", argv: ["npm", "ci", "--ignore-scripts"] },
  { file: "pnpm-lock.yaml", tool: "pnpm", argv: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"] },
];

/** What its installed packages were installed from: when it changes (an update), they're installed again. */
const fileText = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
export const nodeStamp = (p: Plugin) =>
  fileText(join(p.root, "package.json")) + NODE_LOCKS.map((l) => fileText(join(p.root, l.file))).join("");
export const pythonStamp = (p: Plugin) => fileText(join(p.root, "pyproject.toml")) + fileText(join(p.root, "uv.lock"));
const stampFile = (data: string, kind: string) => join(data, `.radar-${kind}-installed`);
export const stampOk = (data: string, kind: string, stamp: string) => fileText(stampFile(data, kind)) === hash(stamp);
export const stampPath = stampFile;
export const writeStamp = (data: string, kind: string, stamp: string) => writeFileSync(stampFile(data, kind), hash(stamp));
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return `${s.length}-${h.toString(16)}`;
}

export type SkillCheck = { name: string; status: Status; findings: Finding[]; attended: boolean; compatibility: string | null };
export type PluginCheck = {
  plugin: string;
  /** The worst of its own findings, its skills' and its problems' (an error in the manifest makes it unavailable). */
  status: Status;
  findings: Finding[];
  skills: SkillCheck[];
  /** What Radar would run to make it ready, in order, each once. */
  steps: Step[];
};

/** Checks a plugin and each of its skills where `c` says it runs. Runs programs to read their versions; changes nothing. */
export function checkPlugin(c: CheckCtx, p: Plugin): PluginCheck {
  const own = PLUGIN.flatMap((k) => k.check(c, p));
  const needs = (n: Needs) => NEEDS.flatMap((k) => k.check(c, n, p));
  const base = needs(needsOf(p.manifest.radar));
  const skills = p.skills.map((s): SkillCheck => {
    const n = needsOf(p.manifest.radar, s.local);
    const findings = p.manifest.radar.skills?.[s.local] ? needs(n) : base;
    const all = [...own, ...findings];
    return {
      name: s.name,
      status: worst(all.map((f) => f.status)),
      findings,
      attended: Boolean(n.attended),
      compatibility: s.compatibility,
    };
  });
  const findings = [...own, ...base];
  const broken = p.problems.some((x) => x.level === "error");
  const steps: Step[] = [];
  for (const f of [...findings, ...skills.flatMap((s) => s.findings)])
    if (f.step && !steps.some((x) => x.title === f.step?.title && x.argv.join(" ") === f.step.argv.join(" "))) steps.push(f.step);
  // System programs first, then packages, then setup steps (which may use both).
  const order = (s: Step) => (s.system ? 0 : s.title.startsWith("install its") ? 1 : 2);
  steps.sort((a, b) => order(a) - order(b));
  return {
    plugin: p.name,
    status: broken ? "unavailable" : worst([...findings.map((f) => f.status), ...skills.map((s) => s.status)]),
    findings,
    skills,
    steps,
  };
}
