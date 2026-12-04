// Prepares a release: sets the version in package.json and moves CHANGELOG.md's [Unreleased] section under that
// version with today's date, leaving a fresh [Unreleased] above it. Writes the section's text to the file named by
// --notes (for the GitHub release). Run by .github/workflows/release.yml; no dependencies.
//
//   node scripts/release.ts <version> [--notes <file>]
//
// <version> is x.y.z (optionally -pre.n), or patch | minor | major from the version in package.json. The first release
// may be the version already there. Refuses an empty [Unreleased], a version that isn't newer, and a malformed one.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg: string): never => {
  console.error(`release: ${msg}`);
  process.exit(1);
};

const args = process.argv.slice(2);
const want = args[0] ?? fail("usage: node scripts/release.ts <x.y.z | patch | minor | major> [--notes <file>]");
const notesAt = args.includes("--notes") ? args[args.indexOf("--notes") + 1] : undefined;

const pkgPath = join(ROOT, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;
const cur = pkg.version.match(SEMVER) ?? fail(`package.json's version ${pkg.version} isn't x.y.z`);
const [maj, min, pat] = [Number(cur[1]), Number(cur[2]), Number(cur[3])];
const version =
  want === "patch"
    ? `${maj}.${min}.${pat + 1}`
    : want === "minor"
      ? `${maj}.${min + 1}.0`
      : want === "major"
        ? `${maj + 1}.0.0`
        : want.replace(/^v/, "");
if (!SEMVER.test(version)) fail(`${want} isn't a version (x.y.z) or patch, minor or major`);

const changelogPath = join(ROOT, "CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");
const released = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+[^\]]*)\]/gm)].map((m) => m[1] as string);
if (released.includes(version)) fail(`CHANGELOG.md already has ${version}`);
const newer = (a: string, b: string) => {
  const x = a.split(/[.-]/).map(Number);
  const y = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
if (released[0] && !newer(version, released[0])) fail(`${version} isn't newer than the last release, ${released[0]}`);

const start = changelog.indexOf("## [Unreleased]");
if (start < 0) fail("CHANGELOG.md has no ## [Unreleased] section");
const bodyStart = changelog.indexOf("\n", start) + 1;
const next = changelog.slice(bodyStart).search(/^## \[/m);
const bodyEnd = next < 0 ? changelog.length : bodyStart + next;
const notes = changelog.slice(bodyStart, bodyEnd).trim();
if (!notes) fail("CHANGELOG.md's [Unreleased] section is empty: nothing to release");

const date = Temporal.Now.plainDateISO().toString();
writeFileSync(
  changelogPath,
  `${changelog.slice(0, start)}## [Unreleased]\n\n## [${version}] - ${date}\n\n${notes}\n\n${changelog.slice(bodyEnd).replace(/^\n+/, "")}`,
);
pkg.version = version;
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
if (notesAt) writeFileSync(notesAt, `${notes}\n`);
console.log(`release: ${version} (${date}); CHANGELOG.md and package.json updated${notesAt ? `, notes in ${notesAt}` : ""}`);
