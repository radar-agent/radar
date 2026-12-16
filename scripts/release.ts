// Prepares a release: sets the version in package.json and moves CHANGELOG.md's [Unreleased] section, together with
// every entry waiting in changes/ (one file per change, removed here), under that version with today's date, leaving a
// fresh [Unreleased] above it. Run it on a branch and open a pull request; once
// it's merged, .github/workflows/release.yml stages the version main names. No dependencies.
//
//   node scripts/release.ts <version> [--notes <file>]
//
// <version> is x.y.z or a prerelease (0.2.0-beta.3), or a keyword from the version in package.json: patch, minor, major,
// or alpha, beta, rc to count up a prerelease (see bump). --notes also writes the section's text to a file. Refuses an
// empty [Unreleased], a version that isn't newer (by semver: 0.2.0-beta.3 < 0.2.0-rc.1 < 0.2.0), and a malformed one.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg: string): never => {
  console.error(`release: ${msg}`);
  process.exit(1);
};

const USAGE = "usage: node scripts/release.ts <x.y.z[-pre.n] | patch | minor | major | alpha | beta | rc> [--notes <file>]";
const args = process.argv.slice(2);
const want = args[0] ?? fail(USAGE);
const notesAt = args.includes("--notes") ? args[args.indexOf("--notes") + 1] : undefined;

type Version = { core: [number, number, number]; pre: string[] };
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const parse = (v: string): Version | null => {
  const m = v.match(SEMVER);
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] } : null;
};
const show = (v: Version) => `${v.core.join(".")}${v.pre.length ? `-${v.pre.join(".")}` : ""}`;
/** Semver precedence: the core first; then a prerelease sorts before its release, and identifiers compare one by
 *  one, numbers as numbers and before words (beta.9 < beta.10 < rc.1). */
const compare = (a: Version, b: Version): number => {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return (a.core[i] as number) - (b.core[i] as number);
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i] as string, b.pre[i] as string];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.pre.length - b.pre.length;
};

const pkgPath = join(ROOT, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };
const cur = parse(pkg.version) ?? fail(`package.json's version ${pkg.version} isn't x.y.z`);
const [maj, min, pat] = cur.core;
const pre = cur.pre.length > 0;
/** The next version for a keyword. patch, minor and major from a prerelease release the version it leads to, as
 *  npm version does (0.2.0-beta.3 + minor = 0.2.0). alpha, beta and rc count up on the same line (beta.3 → beta.4)
 *  or move along it (alpha.2 → beta.1); the first prerelease of a version is named in full (0.2.0-beta.1). */
const bump = (kind: string): Version | null => {
  if (kind === "patch") return { core: pre ? [maj, min, pat] : [maj, min, pat + 1], pre: [] };
  if (kind === "minor") return { core: pre && pat === 0 ? [maj, min, 0] : [maj, min + 1, 0], pre: [] };
  if (kind === "major") return { core: pre && min === 0 && pat === 0 ? [maj, 0, 0] : [maj + 1, 0, 0], pre: [] };
  if (kind === "alpha" || kind === "beta" || kind === "rc") {
    if (!pre)
      fail(`${pkg.version} is a release; name the first ${kind} in full, e.g. node scripts/release.ts ${maj}.${min + 1}.0-${kind}.1`);
    const n = cur.pre[0] === kind && cur.pre.length === 2 && /^\d+$/.test(cur.pre[1] as string) ? Number(cur.pre[1]) + 1 : 1;
    return { core: cur.core, pre: [kind, String(n)] };
  }
  return null;
};
const next = bump(want) ?? parse(want.replace(/^v/, "")) ?? fail(`${want} isn't a version or a keyword. ${USAGE}`);
const version = show(next);

const changelogPath = join(ROOT, "CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");
const released = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+[^\]]*)\]/gm)].map((m) => m[1] as string);
if (released.includes(version)) fail(`CHANGELOG.md already has ${version}`);
const last = released[0] ? parse(released[0]) : null;
if (last && compare(next, last) <= 0) fail(`${version} isn't newer than the last release, ${released[0]}`);

const start = changelog.indexOf("## [Unreleased]");
if (start < 0) fail("CHANGELOG.md has no ## [Unreleased] section");
const bodyStart = changelog.indexOf("\n", start) + 1;
const following = changelog.slice(bodyStart).search(/^## \[/m);
const bodyEnd = following < 0 ? changelog.length : bodyStart + following;
/** Keep a Changelog's section order; a section not named here sorts after these. */
const ORDER = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];
/** Splits a changelog body into its `### Section` parts, each trimmed; text before the first heading is under "". */
const sections = (text: string): Map<string, string> => {
  const out = new Map<string, string[]>();
  let at = "";
  for (const line of text.split("\n")) {
    const h = line.match(/^### (.+?)\s*$/);
    if (h) at = h[1] as string;
    else out.set(at, [...(out.get(at) ?? []), line]);
  }
  return new Map([...out].map(([k, v]) => [k, v.join("\n").trim()]).filter(([, v]) => v) as [string, string][]);
};
const changesDir = join(ROOT, "changes");
const fragments = (() => {
  try {
    return readdirSync(changesDir)
      .filter((f) => f.endsWith(".md") && f !== "README.md")
      .sort();
  } catch {
    return [];
  }
})();
const merged = new Map([...sections(changelog.slice(bodyStart, bodyEnd))].map(([k, v]) => [k, [v]]));
for (const f of fragments) {
  for (const [name, body] of sections(readFileSync(join(changesDir, f), "utf8"))) {
    if (!name) fail(`changes/${f} has text before its first ### section`);
    if (!ORDER.includes(name)) fail(`changes/${f}: ### ${name} isn't a changelog section (${ORDER.join(", ")})`);
    merged.set(name, [...(merged.get(name) ?? []), body]);
  }
}
const rank = (name: string) => (name === "" ? -1 : ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
const notes = [...merged]
  .sort(([a], [b]) => rank(a) - rank(b))
  .map(([name, bodies]) => (name ? `### ${name}\n\n${bodies.join("\n")}` : bodies.join("\n")))
  .join("\n\n");
if (!notes) fail("CHANGELOG.md's [Unreleased] section and changes/ are empty: nothing to release");

const rest = changelog.slice(bodyEnd).replace(/^\n+/, "");
const date = Temporal.Now.plainDateISO().toString();
writeFileSync(
  changelogPath,
  `${changelog.slice(0, start)}## [Unreleased]\n\n## [${version}] - ${date}\n\n${notes}\n${rest ? `\n${rest}` : ""}`,
);
pkg.version = version;
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
if (notesAt) writeFileSync(notesAt, `${notes}\n`);
for (const f of fragments) rmSync(join(changesDir, f));
console.log(
  `release: ${version} (${date}); CHANGELOG.md and package.json updated${notesAt ? `, notes in ${notesAt}` : ""}${fragments.length ? `, ${fragments.length} entries from changes/ folded in` : ""}`,
);
