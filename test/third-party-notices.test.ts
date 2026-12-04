// The license and the notices that ship with the npm package: Radar's own (LICENSE, NOTICE) and those of the code and
// fonts its web UI bundles (packages/web/third-party-notices.ts, written into ui/ at build).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bundled, noticesText, packageDir } from "../packages/web/third-party-notices.ts";

const root = new URL("..", import.meta.url).pathname;

test("Radar is Apache-2.0, and the package ships its license and NOTICE", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { license: string; files: string[] };
  assert.equal(pkg.license, "Apache-2.0");
  assert.ok(pkg.files.includes("LICENSE") && pkg.files.includes("NOTICE") && pkg.files.includes("ui"));
  const license = readFileSync(join(root, "LICENSE"), "utf8");
  assert.match(license, /^\s+Apache License\n\s+Version 2\.0, January 2004/);
  assert.match(license, /END OF TERMS AND CONDITIONS/);
  assert.match(readFileSync(join(root, "NOTICE"), "utf8"), /ui\/THIRD-PARTY-NOTICES\.txt/, "NOTICE points at the UI's notices");
});

test("the web UI's notices name every bundled package once, with its license file and where its source is", () => {
  const dir = mkdtempSync(join(tmpdir(), "notices-"));
  try {
    const nm = join(dir, "node_modules");
    const pkg = (path: string, json: object, files: Record<string, string> = {}) => {
      mkdirSync(join(nm, path), { recursive: true });
      writeFileSync(join(nm, path, "package.json"), JSON.stringify(json));
      for (const [f, t] of Object.entries(files)) writeFileSync(join(nm, path, f), t);
    };
    pkg(
      "layout",
      { name: "layout", version: "1.0.0", license: "EPL-2.0", repository: "git+https://example.com/layout.git" },
      {
        "LICENSE.md": "Eclipse Public License - v 2.0\n",
      },
    );
    pkg("@fonts/sans", { name: "@fonts/sans", version: "5.0.0", license: "OFL-1.1" }, { LICENSE: "SIL Open Font License 1.1\n" });
    pkg("bare", { name: "bare", version: "0.1.0", license: "MIT" });
    mkdirSync(join(nm, "layout", "lib"), { recursive: true });
    const ids = [
      join(nm, "layout", "lib", "main.js"),
      join(nm, "layout", "lib", "worker.js"),
      `\0${join(nm, "@fonts", "sans", "index.css")}?inline`,
      join(nm, "bare", "index.js"),
      join(dir, "src", "App.tsx"),
    ];
    assert.equal(packageDir(join(dir, "src", "App.tsx")), null, "the app's own code isn't third-party");
    const pkgs = bundled(ids);
    assert.deepEqual(
      pkgs.map((p) => `${p.name} ${p.license}`),
      ["@fonts/sans OFL-1.1", "bare MIT", "layout EPL-2.0"],
    );
    const text = noticesText(pkgs);
    assert.match(text, /layout 1\.0\.0\nLicense: EPL-2\.0\nSource: https:\/\/example\.com\/layout\n\nEclipse Public License - v 2\.0/);
    assert.match(text, /SIL Open Font License 1\.1/, "a font's license text travels with it");
    assert.match(text, /bare 0\.1\.0\nLicense: MIT\n\n\(The package ships no license file; its package\.json gives the license as MIT\.\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
