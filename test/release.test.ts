// scripts/release.ts: the version a release pull request bumps to, and the changelog section it writes. Runs the real
// script on a copy, in a temp folder, so the repo's own package.json and CHANGELOG.md are never touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("../scripts/release.ts", import.meta.url).pathname;

/** A folder with the script, a package.json at `version` and a changelog whose newest release is `last`. */
function repo(version: string, last?: string) {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  mkdirSync(join(dir, "scripts"));
  copyFileSync(script, join(dir, "scripts", "release.ts"));
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "x", version }, null, 2)}\n`);
  const older = last ? `\n## [${last}] - 2026-01-01\n\nBefore.\n` : "";
  writeFileSync(join(dir, "CHANGELOG.md"), `# Changelog\n\n## [Unreleased]\n\n- A change.\n${older}`);
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [join(dir, "scripts", "release.ts"), ...args], { encoding: "utf8" });
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string };
    return { ok: r.status === 0, err: r.stderr, version: pkg.version, changelog: readFileSync(join(dir, "CHANGELOG.md"), "utf8") };
  };
  return { dir, run, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const bumps: [from: string, want: string, to: string][] = [
  ["0.1.0", "patch", "0.1.1"],
  ["0.1.0", "minor", "0.2.0"],
  ["0.1.0", "major", "1.0.0"],
  ["0.1.0", "0.2.0-alpha", "0.2.0-alpha"],
  ["0.1.0", "v0.2.0-beta.1", "0.2.0-beta.1"],
  ["0.2.0-beta.3", "beta", "0.2.0-beta.4"],
  ["0.2.0-beta.9", "beta", "0.2.0-beta.10"],
  ["0.2.0-alpha.4", "beta", "0.2.0-beta.1"],
  ["0.2.0-alpha", "alpha", "0.2.0-alpha.1"],
  ["0.2.0-beta.4", "rc", "0.2.0-rc.1"],
  ["0.2.0-rc.2", "minor", "0.2.0"],
  ["0.2.1-rc.1", "minor", "0.3.0"],
  ["0.2.1-rc.1", "patch", "0.2.1"],
  ["1.0.0-rc.1", "major", "1.0.0"],
  ["0.2.0-rc.2", "0.2.0", "0.2.0"],
];

test("a release bumps by keyword or to a version, prereleases included", () => {
  for (const [from, want, to] of bumps) {
    const r = repo(from, from);
    try {
      const out = r.run(want);
      assert.ok(out.ok, `${from} + ${want}: ${out.err}`);
      assert.equal(out.version, to, `${from} + ${want}`);
      assert.match(
        out.changelog,
        new RegExp(
          `## \\[Unreleased\\]\\n\\n## \\[${to.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}\\n\\n- A change\\.\\n\\n## \\[${from.replaceAll(".", "\\.")}\\]`,
        ),
      );
    } finally {
      r.done();
    }
  }
});

test("a release refuses a version that isn't newer by semver, and a prerelease keyword on a release", () => {
  const refused: [from: string, want: string, why: RegExp][] = [
    ["0.2.0-beta.3", "0.2.0-beta.2", /isn't newer/],
    ["0.2.0-beta.10", "0.2.0-beta.9", /isn't newer/],
    ["0.2.0-rc.1", "beta", /isn't newer/],
    ["0.2.0", "0.2.0-rc.5", /isn't newer/],
    ["0.1.0", "beta", /is a release; name the first beta in full, e\.g\. .*0\.2\.0-beta\.1/],
    ["0.1.0", "0.2", /isn't a version or a keyword/],
  ];
  for (const [from, want, why] of refused) {
    const r = repo(from, from);
    try {
      const out = r.run(want);
      assert.ok(!out.ok, `${from} + ${want} should be refused`);
      assert.match(out.err, why, `${from} + ${want}`);
      assert.equal(out.version, from, "nothing is written");
    } finally {
      r.done();
    }
  }
});

test("the first release can be the version package.json already names, and the changelog ends cleanly", () => {
  const r = repo("0.1.0");
  try {
    const out = r.run("0.1.0", "--notes", join(r.dir, "notes.md"));
    assert.ok(out.ok, out.err);
    assert.equal(
      out.changelog,
      `# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - ${out.changelog.match(/\d{4}-\d{2}-\d{2}/)?.[0]}\n\n- A change.\n`,
    );
    assert.equal(readFileSync(join(r.dir, "notes.md"), "utf8"), "- A change.\n");
    assert.ok(!r.run("patch").ok, "an empty [Unreleased] has nothing to release");
  } finally {
    r.done();
  }
});

test("a release folds each change's file in changes/ into its sections, in Keep a Changelog's order, and removes them", () => {
  const r = repo("0.1.0", "0.1.0");
  try {
    writeFileSync(
      join(r.dir, "CHANGELOG.md"),
      "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- An old fix.\n\n## [0.1.0] - 2026-01-01\n\nBefore.\n",
    );
    mkdirSync(join(r.dir, "changes"));
    writeFileSync(join(r.dir, "changes", "README.md"), "How to write one.\n");
    writeFileSync(join(r.dir, "changes", "b-fix.md"), "### Fixed\n\n- A new fix.\n");
    writeFileSync(join(r.dir, "changes", "a-feature.md"), "### Added\n\n- A feature.\n\n### Fixed\n\n- Its fix.\n");
    const out = r.run("patch");
    assert.ok(out.ok, out.err);
    assert.match(
      out.changelog,
      /## \[0\.1\.1\] - \d{4}-\d{2}-\d{2}\n\n### Added\n\n- A feature\.\n\n### Fixed\n\n- An old fix\.\n- Its fix\.\n- A new fix\.\n\n## \[0\.1\.0\]/,
    );
    assert.deepEqual(readdirSync(join(r.dir, "changes")), ["README.md"], "the folded files are gone, the README stays");
  } finally {
    r.done();
  }
});

test("a release refuses a change file with a section Keep a Changelog doesn't have, or text outside a section", () => {
  for (const [body, why] of [
    ["### Improved\n\n- Something.\n", /### Improved isn't a changelog section/],
    ["- Something.\n", /text before its first ### section/],
  ] as const) {
    const r = repo("0.1.0", "0.1.0");
    try {
      mkdirSync(join(r.dir, "changes"));
      writeFileSync(join(r.dir, "changes", "x.md"), body);
      const out = r.run("patch");
      assert.ok(!out.ok);
      assert.match(out.err, why);
      assert.equal(out.version, "0.1.0", "nothing is written");
    } finally {
      r.done();
    }
  }
});
