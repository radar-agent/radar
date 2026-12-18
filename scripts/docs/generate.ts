// Generates the parts of the docs site that come from Radar's code, so they can't drift from it. Run by the site's
// build (`pnpm --dir site build`) and by CI; no dependencies, Node 26 runs it as is. Writes to site/.generated/ and
// the per-harness quickstart pages in docs/site/quickstart/, all gitignored:
//   harnesses.json        every harness adapter (src/harness/registry.ts), with its support label
//   plugs.json            what plugs into Radar, for the landing page: every module (src/cli/modules.ts), harness,
//                         git host and workflow node type, read from their registries
//   cli.md                every command, from `radar help`
//   config.md             every setting, from the Config type's doc comments and DEFAULT_CONFIG
//   quickstart/<slug>.mdx the quickstart for one harness, at a stable URL (docs/site/quickstart/index.mdx reduced)
//   site/public/          the brand assets from assets/ (one copy of each, there)
//   records.md            every kind of record and its fields, from `radar schema --json`
//   changelog.md          CHANGELOG.md, made safe for MDX
//   docs/site/internals/  ARCHITECTURE, MODELS and the roadmap, rendered from their files; links into
//                         docs/plans/ (kept in the repo only) and to other repo files point at GitHub
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES } from "../../src/cli/modules.ts";
import { ADAPTERS as FORGES } from "../../src/forge/registry.ts";
import { ADAPTERS, harnessNotes } from "../../src/harness/registry.ts";
import { DEFAULT_CONFIG } from "../../src/lib/config.ts";
import { NODE_TYPES } from "../../src/nodes/types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "site", ".generated");
const QUICKSTART = join(ROOT, "docs", "site", "quickstart");
mkdirSync(OUT, { recursive: true });

const slugOf = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function harnesses() {
  // What the docs say about each harness comes from its adapter (`docs`).
  const list = ADAPTERS.map((a) => ({
    name: a.name,
    label: a.label,
    slug: slugOf(a.label),
    install: a.install,
    support: a.docs.support,
    blurb: a.docs.blurb,
    supports: a.supports,
    notes: harnessNotes(a),
  }));
  writeFileSync(join(OUT, "harnesses.json"), `${JSON.stringify(list, null, 2)}\n`);
  return list;
}

function plugs() {
  const forges = FORGES.flatMap((f) => f.kinds.map((k) => f.label(k)));
  const nodes = NODE_TYPES.list().map((t) => ({ id: t.id, title: t.title, summary: t.summary, category: t.category }));
  const out = {
    modules: MODULES.map((m) => ({ id: m.id, doc: m.doc })),
    harnesses: ADAPTERS.map((a) => a.label),
    forges: [...new Set(forges)],
    nodes,
  };
  writeFileSync(join(OUT, "plugs.json"), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

function cli() {
  const home = mkdtempSync(join(tmpdir(), "radar-docs-"));
  try {
    const help = execFileSync(process.execPath, [join(ROOT, "bin", "radar.js"), "help"], {
      env: { ...process.env, RADAR_HOME: home, RADAR_NO_TMUTIL: "1", RADAR_NO_GPU_PROBE: "1" },
      encoding: "utf8",
    });
    writeFileSync(join(OUT, "cli.md"), `\`\`\`text\n${help.trimEnd()}\n\`\`\`\n`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Every setting in config.json: its doc comment (a setting without one shares the comment above it), its type as
 *  written in src/lib/config.ts, and its default. */
function config() {
  const src = readFileSync(join(ROOT, "src", "lib", "config.ts"), "utf8");
  const body = src.slice(src.indexOf("export type Config = {"), src.indexOf("\n};", src.indexOf("export type Config = {")));
  const settings: { key: string; type: string; doc: string; shared: boolean }[] = [];
  let doc = "";
  let fresh = false;
  for (const m of body.matchAll(/\/\*\*([\s\S]*?)\*\/|^\s*(\w+):\s*([^\n]+);\s*$/gm)) {
    if (m[1] !== undefined) {
      doc = m[1]
        .split("\n")
        .map((l) => l.replace(/^\s*\*\s?/, "").trim())
        .filter(Boolean)
        .join(" ");
      fresh = true;
    } else if (m[2]) {
      settings.push({ key: m[2], type: (m[3] ?? "").trim(), doc, shared: !fresh });
      fresh = false;
    }
  }
  const defaults = DEFAULT_CONFIG as Record<string, unknown>;
  const missing = Object.keys(defaults).filter((k) => !settings.some((s) => s.key === k));
  if (missing.length)
    throw new Error(`scripts/docs/generate.ts: settings in DEFAULT_CONFIG not found in the Config type: ${missing.join(", ")}`);
  const md = settings.map((s) => {
    const def = JSON.stringify(defaults[s.key]);
    const shown = def.length > 70 ? `\n\n\`\`\`json\n${JSON.stringify(defaults[s.key], null, 2)}\n\`\`\`` : ` \`${def}\``;
    return `### ${s.key}\n\n**Type** \`${s.type.replace(/`/g, "'")}\` · **Default**${shown}\n\n${s.shared ? "(With the setting above.) " : ""}${s.doc.replace(/</g, "&lt;").replace(/\{/g, "&#123;")}\n`;
  });
  writeFileSync(join(OUT, "config.md"), `${md.join("\n")}`);
}

/** docs/site/quickstart/index.mdx, once per harness: each <HarnessTabs> reduced to that harness's block, so the page
 *  is right with no JavaScript and no stored choice (for links and agents). */
function quickstarts(list: ReturnType<typeof harnesses>) {
  for (const f of readdirSync(QUICKSTART)) if (f.endsWith(".mdx") && f !== "index.mdx") rmSync(join(QUICKSTART, f));
  const src = readFileSync(join(QUICKSTART, "index.mdx"), "utf8");
  for (const h of list) {
    let page = src.replace(/<HarnessTabs>([\s\S]*?)<\/HarnessTabs>/g, (_, inner: string) => {
      const block = inner.match(new RegExp(`<Harness name="${h.name}">([\\s\\S]*?)</Harness>`));
      if (!block) throw new Error(`docs/site/quickstart/index.mdx: a <HarnessTabs> has no block for ${h.name}`);
      return dedent(block[1] ?? "").trim();
    });
    page = page
      .replace(/^title: (.*)$/m, `title: "Quickstart with ${h.label}"`)
      .replace(/<HarnessPicker \/>/, `<HarnessPicker current="${h.name}" />\n\n<RememberHarness name="${h.name}" />`);
    writeFileSync(
      join(QUICKSTART, `${h.slug}.mdx`),
      `${page.replace(/^---\n/, `---\n# Generated by scripts/docs/generate.ts from index.mdx: edit that, not this.\n`)}`,
    );
  }
}

function dedent(s: string) {
  const lines = s.split("\n");
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)?.[0].length ?? 0));
  return lines.map((l) => l.slice(indent)).join("\n");
}

/** The site's static files: the logo and icon from assets/, and what was made for the site in assets/docs/. */
function assets() {
  const pub = join(ROOT, "site", "public");
  rmSync(pub, { recursive: true, force: true });
  mkdirSync(join(pub, "diagrams"), { recursive: true });
  const a = (f: string) => join(ROOT, "assets", f);
  copyFileSync(a("radar-icon.svg"), join(pub, "favicon.svg"));
  copyFileSync(a("radar-icon.svg"), join(pub, "radar-icon.svg"));
  copyFileSync(a("radar-logo.svg"), join(pub, "radar-logo.svg"));
  copyFileSync(a("docs/apple-touch-icon.png"), join(pub, "apple-touch-icon.png"));
  copyFileSync(a("docs/radar-background.jpg"), join(pub, "radar-background.jpg"));
  for (const f of readdirSync(a("docs"))) if (f.endsWith(".svg")) copyFileSync(a(`docs/${f}`), join(pub, "diagrams", f));
  // Screenshots of the web UI, from a demo home (scripts/docs/demo-home.ts makes one).
  mkdirSync(join(pub, "screenshots"), { recursive: true });
  for (const f of readdirSync(a("docs/screenshots")))
    if (f.endsWith(".webp")) copyFileSync(a(`docs/screenshots/${f}`), join(pub, "screenshots", f));
  for (const f of readdirSync(join(ROOT, "site", "static"))) copyFileSync(join(ROOT, "site", "static", f), join(pub, f));
}

assets();
/** Markdown that MDX would misread, made literal: outside code, `<` and `{` become entities. HTML comments are dropped. */
function mdxSafe(md: string): string {
  let fenced = false;
  return md
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) =>
          i % 2 ? part : part.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{/g, "&#123;").replace(/\}/g, "&#125;"),
        )
        .join("");
    })
    .join("\n");
}

const BLOB = "https://github.com/radar-agent/radar/blob/main";

function records() {
  const home = mkdtempSync(join(tmpdir(), "radar-docs-"));
  try {
    const json = execFileSync(process.execPath, [join(ROOT, "bin", "radar.js"), "schema", "--json"], {
      env: { ...process.env, RADAR_HOME: home, RADAR_NO_TMUTIL: "1", RADAR_NO_GPU_PROBE: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    type Field = { type: string; access: string; doc?: string; values?: string[]; ref?: string; nullable?: boolean; required?: boolean };
    type Res = {
      name: string;
      doc: string;
      id?: string;
      operations: Record<string, boolean>;
      filters?: Record<string, string>;
      fields: Record<string, Field>;
    };
    const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
    const md = (JSON.parse(json) as Res[]).map((r) => {
      const ops = Object.entries(r.operations)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(", ");
      const filters = Object.entries(r.filters ?? {})
        .map(([k, v]) => `\`--${k}\` (${v})`)
        .join(", ");
      const rows = Object.entries(r.fields).map(([k, f]) => {
        const type = f.type === "enum" && f.values ? f.values.join(" | ") : f.type === "ref" && f.ref ? `ref to ${f.ref}` : f.type;
        const who = f.access === "rw" ? "read, set" : f.access === "create" ? "set on create" : "read only";
        return `| \`${k}\`${f.required ? " (required)" : ""} | ${cell(type)}${f.nullable ? ", or empty" : ""} | ${who} | ${cell(f.doc ?? "")} |`;
      });
      return `## ${r.name}\n\n${r.doc}${r.id ? ` Ids look like \`${r.id}\`.` : ""}\n\n**Operations** ${ops}${filters ? ` · **Filters** ${filters}` : ""}\n\n| Field | Type | Who | What |\n|---|---|---|---|\n${rows.join("\n")}\n`;
    });
    writeFileSync(join(OUT, "records.md"), mdxSafe(md.join("\n")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function changelog() {
  const text = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").replace(/^# Changelog\n+/, "");
  writeFileSync(join(OUT, "changelog.md"), mdxSafe(text));
}

/** The contributor docs that are public, as pages. Links to each other stay on the site; anything else in the repo
 *  (the plans, source files, other docs) goes to GitHub. */
function internals() {
  const pages: Record<string, { file: string; title: string; description: string }> = {
    architecture: {
      file: "docs/ARCHITECTURE.md",
      title: "Architecture",
      description: "How Radar is built, and the invariants each part keeps. Written for contributors and their agents.",
    },
    models: {
      file: "docs/MODELS.md",
      title: "Models: the internals",
      description: "How a configuration becomes a process: the four layers, availability, discovery, and how the lead chooses.",
    },
    roadmap: { file: "docs/ROADMAP.md", title: "Roadmap", description: "What we're building next." },
  };
  const dir = join(ROOT, "docs", "site", "internals");
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.endsWith(".mdx")) rmSync(join(dir, f));
  const onSite = new Map(Object.entries(pages).map(([slug, p]) => [p.file, `/docs/internals/${slug}`]));
  for (const [slug, p] of Object.entries(pages)) {
    const from = dirname(join(ROOT, p.file));
    const body = readFileSync(join(ROOT, p.file), "utf8")
      .replace(/^# .*\n+/, "")
      .replace(/\]\(([^)#\s]+)(#[^)\s]*)?\)/g, (all, target: string, hash = "") => {
        if (/^[a-z]+:/.test(target)) return all;
        const repoPath = join(from, target).slice(ROOT.length + 1);
        const site = onSite.get(repoPath);
        return `](${site ? `${site}${hash}` : `${BLOB}/${repoPath}${hash}`})`;
      });
    writeFileSync(
      join(dir, `${slug}.mdx`),
      `---\n# Generated by scripts/docs/generate.ts from ${p.file}: edit that, not this.\ntitle: ${JSON.stringify(p.title)}\ndescription: ${JSON.stringify(p.description)}\n---\n\n${mdxSafe(body)}`,
    );
  }
}

const list = harnesses();
const plugged = plugs();
cli();
config();
records();
changelog();
internals();
quickstarts(list);
console.log(
  `docs: generated ${list.length} harnesses, ${plugged.modules.length} modules and ${plugged.nodes.length} node types, the reference (commands, config, records), the changelog, the internals and ${list.length} quickstart pages`,
);
