// Architecture rules, checked on the source (one entry each in RULES):
//   - all SQL lives in src/data/ (or a listed module's own src/<module>/data/), and the data layer imports nothing in
//     src/ but src/lib/ and src/data/;
//   - src/ is layered: every folder is in one layer of LAYERS, and a module imports only its own layer or lower;
//   - the import graph has no cycles.
//
// The import graph is the one Node loads: `import … from` and `export … from` with a relative specifier, a bare
// `import "…"`, and `await import("…")` with a literal one. `import type` and `export type` are no edge;
// `import { type A }` is one. A dynamic import counts like a static one.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

type Source = { path: string; text: string; code: string };
/** `show`: how the violation prints, when `path:line: text` isn't it. */
type Violation = { path: string; line: number; text: string; show?: string };
type Rule = { name: string; why: string; find: () => Violation[] };

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") ? [p] : [];
  });
}

/** The source with comments blanked (kept to the same lines), so prose about SQL in a comment isn't SQL. A `//` only
 *  starts a comment at a line's start or after whitespace, so a URL in a string (`https://…`) survives. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .map((l) => l.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

const toSource = (path: string, text: string): Source => ({ path, text, code: stripComments(text) });
const sources: Source[] = walk(SRC).map((p) => toSource(relative(ROOT, p).split(sep).join("/"), readFileSync(p, "utf8")));
const known = new Set(sources.map((s) => s.path));

function matches(s: Source, patterns: RegExp[]): Violation[] {
  const out: Violation[] = [];
  const lines = s.code.split("\n");
  lines.forEach((l, i) => {
    if (patterns.some((re) => re.test(l))) out.push({ path: s.path, line: i + 1, text: l.trim().slice(0, 160) });
  });
  return out;
}

/** A rule checked file by file, on the files it applies to. */
const perFile = (applies: (path: string) => boolean, check: (s: Source) => Violation[]) => () =>
  sources.filter((s) => applies(s.path)).flatMap(check);

/** A listed module's own data layer (src/<module>/data/): its tables and queries, held to src/data/'s rules. */
const moduleData = (p: string) => /^src\/([a-z0-9-]+)\/data\//.exec(p)?.[1];
const inData = (p: string) => p.startsWith("src/data/") || listed.includes(moduleData(p) ?? "");

/** One import of a module in src/ (or, for a file outside src/, any relative one). `to` is the imported file, from the
 *  repo's root; `typeOnly`: `import type` or `export type`, which Node never loads. */
type Import = { from: string; to: string; line: number; text: string; typeOnly: boolean; dynamic: boolean };

// `import … from "…"`, `export … from "…"` (the clause may span lines), at the start of a statement.
const STATIC = /(?<=^|[;{}\n])[ \t]*(?:import|export)\s+(type\s+)?[\w$*{}\s,]*?\s*from\s*["']([^"']+)["']/g;
// `import "…"`: loaded for its effects.
const BARE = /(?<=^|[;\n])[ \t]*import\s*["']([^"']+)["']/g;
// `import("…")`: a dynamic import, or a type (`import("…").Home`, `typeof import("…")`), which isn't one.
const DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']\s*\)(\s*\.\s*([A-Za-z_$][\w$]*))?/g;

/** A file's relative imports and re-exports, static and dynamic, with the line each starts on. */
function importsOf(s: Source, all = false): Import[] {
  const out: Import[] = [];
  const lineAt = (i: number) => s.code.slice(0, i).split("\n").length;
  const add = (spec: string, at: number, typeOnly: boolean, dynamic: boolean) => {
    if (!spec.startsWith(".")) return; // node: built-ins and packages
    const to = relative(ROOT, resolve(ROOT, dirname(s.path), spec))
      .split(sep)
      .join("/");
    if (!all && !known.has(to)) return;
    const line = lineAt(at);
    out.push({ from: s.path, to, line, text: (s.code.split("\n")[line - 1] ?? "").trim().slice(0, 160), typeOnly, dynamic });
  };
  for (const m of s.code.matchAll(STATIC))
    add(m[2] as string, (m.index ?? 0) + (m[0].length - m[0].trimStart().length), Boolean(m[1]), false);
  for (const m of s.code.matchAll(BARE)) add(m[1] as string, (m.index ?? 0) + (m[0].length - m[0].trimStart().length), false, false);
  for (const m of s.code.matchAll(DYNAMIC)) {
    const before = s.code.slice(Math.max(0, (m.index ?? 0) - 12), m.index);
    const member = m[3];
    if (/\btypeof\s*$/.test(before) || (member && !["then", "catch", "finally"].includes(member))) continue;
    add(m[1] as string, m.index ?? 0, false, true);
  }
  return out.sort((a, b) => a.line - b.line);
}

const imports = new Map(sources.map((s) => [s.path, importsOf(s)]));
/** The edges Node loads: every import but the type-only ones. */
const runtime = (path: string) => (imports.get(path) ?? []).filter((i) => !i.typeOnly);

// Lowest first. A module may import its own layer or a lower one, never a higher one.
const LAYERS: { name: string; why: string; folders: string[] }[] = [
  {
    name: "lib",
    why: "what everything stands on: the home, config.json and its shapes, logging, time, running a process; no records",
    folders: ["lib"],
  },
  {
    name: "data",
    why: "the database: the connection, migrations, one adapter per table and the queries; dumb CRUD, no business rules",
    folders: ["data"],
  },
  {
    name: "domain",
    why: "the records and their rules (tickets, the pool, memory, PRs, asks, configurations, the policy engine) and what is built from them (an agent's context, a one-shot agent run, the briefing, the invariants); no loop, no worker",
    folders: [
      // records and their rules
      "tasks",
      "pool",
      "memory",
      "identity",
      "roles",
      "secrets",
      "machines",
      "usage",
      "settings",
      "inbox",
      "resources",
      // pull requests: following them, rounds of fixes, step-backs, review drafts (forge-neutral)
      "prs",
      // the outside world: the git hosts (one adapter each), connected services, Herdr's tabs
      "forge",
      "services",
      "herdr",
      // models: the four layers, the harness adapters, a one-shot run (runRole), and the policy engine they call
      "harness",
      "policy",
      // what's built from the records
      "context",
      // what a source outside Radar hands what it finds to (filled by modules: ingest)
      "pipelines",
      "ingest",
      "learn",
      "voices",
      "styles",
      "render",
      "stance",
      "review",
      // what an invariant is, which modules add theirs to (filled by modules; checked by invariants)
      "audit",
      "invariants",
      "evals",
      // which role runs each stage, per stream and repo (a module: fills the stage-roles point)
      "workflows",
      // the workflow language: the document, the catalog of node types and value types modules add to, the checker,
      // edits by operations, the text view (filled by modules; run by flows)
      "nodes",
      // work in steps that follow each other by state, each a ticket or another flow (a module: a conductor job)
      "flows",
      // Radar's commands as typed tools for agents (a module: its files are module.ts and cli.ts, in the top layer)
      "tools",
      // plugins in Claude Code's format and what each needs (a module: a layer of skills and roles, its commands)
      "plugins",
      // the issue tracker each repo's team uses: tickets' issues, what PRs say, issues moved as the work moves (a module)
      "trackers",
      // each ticket's story rewritten as one current account when the picture changes (a module: the story stage)
      "stories",
      // each ticket's kind, difficulty and size, and how its work went (a module: profiles, outcomes, the reference set)
      "fit",
      // folders whose entries must land in the order of their names, and the conflict a PR has with them (a module)
      "ordered",
      "onboarding",
    ],
  },
  {
    name: "orchestration",
    why: "the processes that run unattended and drive agents: the conductor and the worker, the lead's sessions and news, worker machines, and the hook every agent's tool call goes through",
    folders: ["conductor", "lead", "node", "hook"],
  },
  {
    name: "interfaces",
    why: "how people reach Radar: the command line and the web UI; nothing imports them",
    folders: ["cli", "ui"],
  },
];

const folderOf = (path: string) => path.split("/")[1] ?? "";
const layerOf = new Map(LAYERS.flatMap((l, i) => l.folders.map((f) => [f, i] as const)));
const layerName = (i: number) => LAYERS[i]?.name ?? "?";

// Files placed by their name, whatever their folder: a module's `module.ts` registers all of its contributions, and its
// `cli.ts` and `web.ts` hold its commands and web routes, so all three sit in the top layer.
const FILE_LAYERS: Record<string, string> = { "module.ts": "interfaces", "cli.ts": "interfaces", "web.ts": "interfaces" };
// A module's commands and routes may also sit in its own `cli/` and `web/` folders (src/<module>/cli/…).
const byName = (path: string): string | undefined =>
  FILE_LAYERS[path.split("/").at(-1) ?? ""] ??
  (/^src\/[^/]+\/(cli|web)\//.test(path) && folderOf(path) !== "cli"
    ? "interfaces"
    : moduleData(path) && folderOf(path) !== "data"
      ? "data"
      : undefined);
const layerOfPath = (path: string): number | undefined => {
  const named = byName(path);
  return named ? LAYERS.findIndex((l) => l.name === named) : layerOf.get(folderOf(path));
};

// The modules (src/cli/modules.ts): one line each, `(await import("../<id>/module.ts")).default,`.
const ROOT_LIST = "src/cli/modules.ts";
const MODULE_LINE = /^\s*\(await import\("\.\.\/([a-z0-9-]+)\/module\.ts"\)\)\.default,\s*$/;
const listed = (sources.find((s) => s.path === ROOT_LIST)?.code ?? "")
  .split("\n")
  .map((l) => MODULE_LINE.exec(l)?.[1])
  .filter((id): id is string => Boolean(id));

/** The runtime import graph's strongly connected components with more than one module (or a module importing itself). */
function cyclicComponents(): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  let next = 0;
  const visit = (v: string) => {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    onStack.add(v);
    for (const { to } of runtime(v)) {
      if (!index.has(to)) {
        visit(to);
        low.set(v, Math.min(low.get(v) as number, low.get(to) as number));
      } else if (onStack.has(to)) low.set(v, Math.min(low.get(v) as number, index.get(to) as number));
    }
    if (low.get(v) !== index.get(v)) return;
    const c: string[] = [];
    let w: string;
    do {
      w = stack.pop() as string;
      onStack.delete(w);
      c.push(w);
    } while (w !== v);
    if (c.length > 1 || runtime(v).some((i) => i.to === v)) out.push(c.sort());
  };
  for (const s of sources) if (!index.has(s.path)) visit(s.path);
  return out;
}

/** For each module of a component, the shortest cycle through it, as a path (`a → b → a`), without repeats. */
function cyclePaths(component: string[]): string[] {
  const inside = new Set(component);
  const found = new Set<string>();
  for (const start of component) {
    const prev = new Map<string, string>();
    const queue = [start];
    let end: string | null = null;
    while (queue.length && !end) {
      const v = queue.shift() as string;
      for (const { to } of runtime(v)) {
        if (!inside.has(to)) continue;
        if (to === start) {
          end = v;
          break;
        }
        if (!prev.has(to)) {
          prev.set(to, v);
          queue.push(to);
        }
      }
    }
    if (!end) continue;
    const path = [end];
    while (path[0] !== start) path.unshift(prev.get(path[0] as string) as string);
    const at = path.indexOf([...path].sort()[0] as string);
    const turned = [...path.slice(at), ...path.slice(0, at)];
    found.add([...turned, turned[0]].join(" → "));
  }
  return [...found];
}

// SQL as it's written in this codebase: upper-case keywords in their statement shapes, so prose doesn't match.
// `.prepare(` and `db.exec(` are node:sqlite's ways to run a statement (a regex's `.exec(` is not flagged).
const SQL: RegExp[] = [
  /\.prepare\(/,
  /\bdb\.exec\(/,
  /\bSELECT\s+(?:DISTINCT\s+)?(?:\*|[\w.]+|COUNT\(|SUM\(|MAX\(|MIN\(|1\b)[\s\S]*\bFROM\s+\w+/,
  /\bINSERT\s+(?:OR\s+(?:IGNORE|REPLACE)\s+)?INTO\s+\w+/,
  /\bUPDATE\s+\w+\s+SET\b/,
  /\bDELETE\s+FROM\s+\w+/,
  /\b(?:CREATE|DROP|ALTER)\s+(?:TABLE|INDEX|TRIGGER|VIEW)\b/,
  /\bPRAGMA\s+\w+/,
  /\bON\s+CONFLICT\s*\(/,
  // Fragments a statement is built from: they belong with it.
  /\bjson_(?:extract|each|object|array|patch|group_array|group_object)\(/,
  /\b(?:NOT\s+)?IN\s*\(\s*'/,
  /\bCOALESCE\(/,
  /\bIS\s+(?:NOT\s+)?NULL\b/,
  /\b\w+\s*(?:=|<=|>=|<>|!=|<|>|LIKE)\s*\?(?=[\s"'`,)]|$)/, // a placeholder comparison: `repo = ?`
];

const RULES: Rule[] = [
  {
    name: "no SQL outside src/data/",
    why: "services call the table adapters (src/data/tables/) and queries (src/data/queries/); one place holds every statement",
    find: perFile(
      (p) => !inData(p),
      (s) => matches(s, SQL),
    ),
  },
  {
    name: "src/data/ imports nothing from src/ but src/lib/ (a module's data/, also its own data/)",
    why: "the data layer is dumb CRUD and queries: no business rules, and no way for a cycle to run through it (types included)",
    find: perFile(inData, (s) =>
      importsOf(s, true)
        .filter(
          (i) =>
            i.to.startsWith("src/") &&
            !i.to.startsWith("src/data/") &&
            !i.to.startsWith("src/lib/") &&
            !(moduleData(s.path) && moduleData(i.to) === moduleData(s.path)),
        )
        .map((i) => ({ ...i, path: s.path })),
    ),
  },
  {
    name: "no import cycles",
    why: "a module in a cycle can't be loaded, read or tested without the others, and whichever loads first sees the other half-built",
    find: () =>
      cyclicComponents().flatMap((c) => cyclePaths(c).map((p) => ({ path: c[0] as string, line: 0, text: p, show: `cycle: ${p}` }))),
  },
  {
    name: "every folder in src/ is in exactly one layer",
    why: "a new folder says where it sits (LAYERS, above, and docs/ARCHITECTURE.md), or the layer rule can't hold it",
    find: () => {
      const placed = LAYERS.flatMap((l) => l.folders);
      const folders = [...new Set(sources.map((s) => folderOf(s.path)))];
      return [
        ...folders.filter((f) => !layerOf.has(f)).map((f) => ({ path: `src/${f}/`, line: 0, text: "", show: `src/${f}/ is in no layer` })),
        ...placed
          .filter((f, i) => placed.indexOf(f) !== i)
          .map((f) => ({ path: `src/${f}/`, line: 0, text: "", show: `src/${f}/ is in two layers` })),
        ...placed
          .filter((f) => !folders.includes(f))
          .map((f) => ({ path: `src/${f}/`, line: 0, text: "", show: `src/${f}/ is in LAYERS but doesn't exist` })),
      ];
    },
  },
  {
    name: "a module imports only its own layer or lower",
    why: "what the code is decides what it may use: records don't reach into the processes that run on them, nor those into the CLI",
    find: () =>
      sources.flatMap((s) =>
        runtime(s.path)
          .filter((i) => (layerOfPath(i.to) ?? -1) > (layerOfPath(s.path) ?? Number.MAX_SAFE_INTEGER))
          .map((i) => {
            const [a, b] = [layerName(layerOfPath(s.path) as number), layerName(layerOfPath(i.to) as number)];
            return { ...i, path: s.path, show: `${s.path}:${i.line} → ${i.to} (layer ${a} imports layer ${b})` };
          }),
      ),
  },
  {
    name: "a service's folder is its own: only the service registry imports it, and services don't import each other",
    why: "everything a service calls lives in src/services/<id>/; the rest of Radar reaches it through the Service contract (src/services/service.ts) and the registry (src/services/index.ts), so adding or removing one touches nothing else",
    find: () => {
      // `cli/` holds the module's own commands, not a service.
      const svcOf = (p: string) => {
        const id = /^src\/services\/([^/]+)\//.exec(p)?.[1] ?? null;
        return id === "cli" ? null : id;
      };
      return sources.flatMap((s) =>
        (imports.get(s.path) ?? [])
          .filter((i) => {
            const to = svcOf(i.to);
            if (!to) return false;
            if (s.path === "src/services/index.ts") return false;
            return svcOf(s.path) !== to;
          })
          .map((i) => ({ ...i, path: s.path })),
      );
    },
  },
  {
    name: "only the list of modules imports a module.ts, and it lists every one",
    why: "a module is reached through the extension points it fills, never directly; the list (src/cli/modules.ts) is the one place that names it, one line each, so taking it out is its folder and that line",
    find: () => {
      const files = sources.filter((s) => /^src\/[^/]+\/module\.ts$/.test(s.path)).map((s) => folderOf(s.path));
      return [
        ...sources.flatMap((s) =>
          (imports.get(s.path) ?? [])
            .filter((i) => /\/module\.ts$/.test(i.to) && i.to !== "src/lib/modules.ts" && s.path !== ROOT_LIST)
            .map((i) => ({ ...i, path: s.path })),
        ),
        ...files
          .filter((f) => !listed.includes(f))
          .map((f) => ({ path: `src/${f}/module.ts`, line: 0, text: "", show: `src/${f}/module.ts isn't in ${ROOT_LIST}` })),
        ...listed
          .filter((f) => !files.includes(f))
          .map((f) => ({ path: ROOT_LIST, line: 0, text: "", show: `${ROOT_LIST} lists ${f}, which has no src/${f}/module.ts` })),
      ];
    },
  },
  {
    name: "a module's folder is its own: nothing outside it imports it, and modules don't import each other",
    why: "core and other modules reach a module through the extension points it fills (src/lib/modules.ts), so removing it breaks nothing; `import type` counts too, since the build fails without the module",
    find: () =>
      sources.flatMap((s) =>
        (imports.get(s.path) ?? [])
          .filter((i) => listed.includes(folderOf(i.to)) && folderOf(s.path) !== folderOf(i.to) && s.path !== ROOT_LIST)
          .map((i) => ({ ...i, path: s.path, show: `${s.path}:${i.line} → ${i.to} (the ${folderOf(i.to)} module)` })),
      ),
  },
  {
    name: "nothing outside src/cli/ imports src/cli/, but a module's own commands and entry",
    why: "the CLI parses arguments and prints; what it calls is shared with the web UI and agents, so nothing may depend on it",
    find: () =>
      sources
        .filter((s) => folderOf(s.path) !== "cli" && !byName(s.path))
        .flatMap((s) => (imports.get(s.path) ?? []).filter((i) => folderOf(i.to) === "cli").map((i) => ({ ...i, path: s.path }))),
  },
  {
    name: "nothing outside src/ui/ imports src/ui/, but `radar ui` starting its server and a module's own routes and entry",
    why: "the web UI's API and pages serve the browser; what they call is shared with the CLI, so nothing may depend on them",
    find: () =>
      sources
        .filter((s) => folderOf(s.path) !== "ui" && !byName(s.path))
        .flatMap((s) =>
          (imports.get(s.path) ?? [])
            .filter((i) => folderOf(i.to) === "ui" && !(s.path === "src/cli/commands/ui.ts" && i.to === "src/ui/server.ts"))
            .map((i) => ({ ...i, path: s.path })),
        ),
  },
];

const shown = (v: Violation) => v.show ?? `${v.path}:${v.line}: ${v.text}`;

for (const rule of RULES)
  test(`architecture: ${rule.name}`, () => {
    const found = rule.find();
    assert.deepEqual(found.map(shown), [], `${rule.name} (${rule.why}):\n${found.map((v) => `  ${shown(v)}`).join("\n")}`);
  });

test("architecture: the SQL patterns catch SQL and leave prose and regexes alone", () => {
  const hit = (l: string) => SQL.some((re) => re.test(l));
  for (const sql of [
    'db.prepare("SELECT 1 FROM tickets WHERE id = ?")',
    "`SELECT t.* FROM relations r JOIN tickets t`",
    '"INSERT OR IGNORE INTO relations (src) VALUES (?)"',
    '"UPDATE tickets SET status = ?"',
    '"DELETE FROM relations WHERE src = ?"',
    'db.exec("BEGIN")',
    '"SELECT COUNT(*) AS n FROM usage"',
  ])
    assert.ok(hit(sql), sql);
  for (const prose of [
    "const m = /^Bearer (.+)$/.exec(header)",
    '"Update the ticket and select from the list"',
    '"select a model from the list"',
    '"radar update rd-4f2a9k --status done"',
    '"From the ticket, select IN the brief: is it null?"',
  ])
    assert.ok(!hit(prose), prose);
});

test("architecture: the import reader sees what Node loads, and only that", () => {
  const src = toSource(
    "src/x/a.ts",
    [
      'import { a } from "./b.ts";',
      "import {",
      "  c,",
      "  d,",
      '} from "./c.ts";',
      'import type { T } from "./t.ts";',
      'export type { U } from "./u.ts";',
      'import { type V } from "./v.ts";',
      'export * from "./e.ts";',
      'export { f } from "../y/f.ts";',
      'import "./side.ts";',
      'const g = await import("./g.ts");',
      'type H = import("./h.ts").Home;',
      'type I = typeof import("./i.ts");',
      '// import { j } from "./j.ts";',
      'const s = "not an import from \\"./k.ts\\"";',
    ].join("\n"),
  );
  const got = importsOf(src, true).map((i) => `${i.to}:${i.line}${i.typeOnly ? " type" : ""}${i.dynamic ? " dynamic" : ""}`);
  assert.deepEqual(got, [
    "src/x/b.ts:1",
    "src/x/c.ts:2",
    "src/x/t.ts:6 type",
    "src/x/u.ts:7 type",
    "src/x/v.ts:8",
    "src/x/e.ts:9",
    "src/y/f.ts:10",
    "src/x/side.ts:11",
    "src/x/g.ts:12 dynamic",
  ]);
});
