// Checks the commands and settings in docs/site/ against Radar's code, so a renamed command or setting fails CI
// instead of reaching a reader. No dependencies; run from anywhere: `node scripts/docs/check-snippets.ts`.
//   - every `radar <command>` in a sh/bash block is a command `radar` has (one in src/cli/commands/index.ts);
//   - every `radar patch config config --<setting>` names a setting Config has;
//   - every `radar init --harness <name>` names a harness Radar has;
//   - every configuration in `radar models route|test`, and a model-level one in `enable|disable`, parses
//     (harness/connection/model@effort) and names a harness Radar has;
//   - every ```json config block is a config.json Radar accepts (loaded and validated by loadConfig);
//   - every link to /docs/reference/config#<anchor> names a setting;
//   - every <HarnessTabs> has a <Harness name="…"> for each harness Radar has (the site's build refuses one that
//     doesn't, so a new harness fails here first, not only in the docs deploy).
// Until the command table exists (docs/plans/docs.md, product work 3), flags other than these aren't checked.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS as REGISTRY } from "../../src/cli/commands/index.ts";
import { harnessNames } from "../../src/harness/registry.ts";
import { parseRoute } from "../../src/harness/routes.ts";
import { DEFAULT_CONFIG, loadConfig } from "../../src/lib/config.ts";
import { homeAt } from "../../src/lib/home.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOCS = join(ROOT, "docs", "site");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".mdx") || p.endsWith(".md") ? [p] : [];
  });

/** The commands `radar` dispatches: the first word of every command's name in src/cli/commands/index.ts, and each
 *  one-word other spelling (`machines`). */
function commands(): Set<string> {
  const set = new Set<string>();
  for (const c of REGISTRY) for (const n of [c.name, ...(c.aliases ?? [])]) if (n && !n.includes(" ")) set.add(n);
  for (const c of REGISTRY) if (c.name) set.add(c.name.split(" ")[0] as string);
  if (set.size < 20) throw new Error(`check-snippets: found only ${set.size} commands in src/cli/commands/index.ts`);
  return set;
}

const COMMANDS = commands();
const SETTINGS = new Set(Object.keys(DEFAULT_CONFIG));
const HARNESSES = new Set(["auto", ...harnessNames()]);
const problems: string[] = [];

function checkConfig(where: string, json: string) {
  const dir = mkdtempSync(join(tmpdir(), "radar-snippet-"));
  try {
    writeFileSync(join(dir, "config.json"), json);
    loadConfig(homeAt(dir));
  } catch (e) {
    problems.push(`${where}: config block isn't valid: ${(e as Error).message.replace(dir, "~/.radar")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const file of walk(DOCS)) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  for (const block of text.matchAll(/```(\w+)([^\n]*)\n([\s\S]*?)```/g)) {
    const [, lang, meta = "", body = ""] = block;
    const line = text.slice(0, block.index).split("\n").length;
    if (lang === "json" && /\bconfig\b/.test(meta)) checkConfig(`${rel}:${line}`, body);
    if (lang !== "sh" && lang !== "bash") continue;
    body.split("\n").forEach((raw, i) => {
      const cmd = raw
        .replace(/#.*$/, "")
        .replace(/^\s*\$\s*/, "")
        .trim();
      const m = cmd.match(/^radar(?:\s+-p\s+\S+)?\s+([\w-]+)(.*)$/);
      if (!m) return;
      const [, name = "", rest = ""] = m;
      const at = `${rel}:${line + 1 + i}`;
      if (!COMMANDS.has(name)) problems.push(`${at}: radar has no command "${name}"`);
      if (name === "patch" && /^\s+config\s+config\b/.test(rest))
        for (const f of rest.matchAll(/--([\w.]+)/g)) {
          const key = (f[1] as string).split(".")[0] as string;
          if (!SETTINGS.has(key)) problems.push(`${at}: config has no setting "${key}"`);
        }
      if (name === "models") {
        const [sub = "", ...args] = rest
          .trim()
          .split(/\s+/)
          .map((x) => x.replace(/^['"]|['"]$/g, ""));
        const configs =
          sub === "route"
            ? args.slice(1)
            : sub === "test"
              ? args.slice(0, 1)
              : ["enable", "disable"].includes(sub)
                ? args.slice(0, 1).filter((x) => x.split("/").length >= 3)
                : [];
        for (const c of configs.filter((x) => x && !x.startsWith("-") && !x.startsWith("<"))) {
          try {
            const r = parseRoute(c);
            if (!HARNESSES.has(r.harness)) problems.push(`${at}: ${c}: radar has no harness "${r.harness}"`);
          } catch (e) {
            problems.push(`${at}: ${(e as Error).message}`);
          }
        }
      }
      if (name === "init") {
        const h = rest.match(/--harness\s+(\S+)/)?.[1];
        if (h && !h.startsWith("<") && !HARNESSES.has(h)) problems.push(`${at}: radar has no harness "${h}"`);
      }
    });
  }
  for (const tabs of text.matchAll(/<HarnessTabs>([\s\S]*?)<\/HarnessTabs>/g)) {
    const named = new Set([...(tabs[1] as string).matchAll(/<Harness name="([\w-]+)"/g)].map((m) => m[1] as string));
    const missing = harnessNames().filter((h) => !named.has(h));
    const line = text.slice(0, tabs.index).split("\n").length;
    if (missing.length) problems.push(`${rel}:${line}: <HarnessTabs> has no <Harness name="…"> for ${missing.join(", ")}`);
  }
  for (const a of text.matchAll(/\/docs\/reference\/config#([\w-]+)/g)) {
    const anchor = a[1] as string;
    if (![...SETTINGS].some((s) => s.toLowerCase() === anchor))
      problems.push(`${rel}: links to config setting #${anchor}, which doesn't exist`);
  }
}

if (problems.length) {
  console.error(`check-snippets: ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`check-snippets: every radar command and setting in docs/site/ exists (${COMMANDS.size} commands, ${SETTINGS.size} settings)`);
