// The web UI's bundle carries other people's code and fonts (React, the work graph's layout engine, Inter…), and their
// licenses ask that their notices travel with it. Vite calls `notices` with every module in the bundle; it finds the
// package each came from and writes one text file: each package's name, version, license, where its source is, and its
// license file as shipped. `radar ui` serves it from ui/, and the npm package ships it (NOTICE points at it).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export type Bundled = { name: string; version: string; license: string; source: string | null; text: string | null };

const NM = `${sep}node_modules${sep}`;

/** The folder of the package a module file belongs to, or null for the app's own code. */
export function packageDir(id: string): string | null {
  const file = id.replace(/^\0/, "").split("?")[0] as string;
  const at = file.lastIndexOf(NM);
  if (at < 0) return null;
  const rest = file.slice(at + NM.length).split(sep);
  const depth = rest[0]?.startsWith("@") ? 2 : 1;
  if (rest.length <= depth) return null;
  return file.slice(0, at + NM.length) + rest.slice(0, depth).join(sep);
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i;

/** What one package says about itself: its license and the files that carry it. */
export function readPackage(dir: string): Bundled | null {
  const pj = join(dir, "package.json");
  if (!existsSync(pj)) return null;
  const p = JSON.parse(readFileSync(pj, "utf8")) as {
    name?: string;
    version?: string;
    license?: string | { type?: string };
    repository?: string | { url?: string };
    homepage?: string;
  };
  if (!p.name) return null;
  const files = readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort();
  const text = files.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("\n\n") || null;
  const repo = typeof p.repository === "string" ? p.repository : p.repository?.url;
  const source = (repo ?? p.homepage ?? null)?.replace(/^git\+/, "").replace(/\.git$/, "") ?? null;
  const license = typeof p.license === "string" ? p.license : (p.license?.type ?? "see its license file");
  return { name: p.name, version: p.version ?? "", license, source, text };
}

/** Every package the bundle's modules came from, once each, by name. `also`: package folders that reach the bundle
 *  another way (CSS a stylesheet imports, which never passes through the module graph). */
export function bundled(moduleIds: Iterable<string>, also: string[] = []): Bundled[] {
  const dirs = new Set<string>(also);
  for (const id of moduleIds) {
    const d = packageDir(id);
    if (d) dirs.add(d);
  }
  const byName = new Map<string, Bundled>();
  for (const d of dirs) {
    // A package's inner package.json (a subpath export) belongs to its nearest real package.
    let dir = d;
    let p = readPackage(dir);
    while (!p && dirname(dir) !== dir && !dir.endsWith(`${sep}node_modules`)) {
      dir = dirname(dir);
      p = readPackage(dir);
    }
    if (p && !byName.has(`${p.name}@${p.version}`)) byName.set(`${p.name}@${p.version}`, p);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** The notices file's text. */
export function noticesText(pkgs: Bundled[]): string {
  const head = [
    "Third-party software in Radar's web UI",
    "",
    "Radar's web UI (this folder) is built with the packages below, each under its own license, reproduced here as the",
    "package ships it. Radar itself is under the Apache License 2.0 (LICENSE and NOTICE at the package's root).",
    "",
  ];
  const body = pkgs.map((p) =>
    [
      "-".repeat(78),
      `${p.name}${p.version ? ` ${p.version}` : ""}`,
      `License: ${p.license}`,
      ...(p.source ? [`Source: ${p.source}`] : []),
      "",
      p.text ?? `(The package ships no license file; its package.json gives the license as ${p.license}.)`,
      "",
    ].join("\n"),
  );
  return `${[...head, ...body].join("\n").trimEnd()}\n`;
}

/** The Vite plugin: writes THIRD-PARTY-NOTICES.txt beside the bundle. `css`: packages a stylesheet imports (by name,
 *  from `root`'s node_modules). */
export function notices(o: { root: string; css?: string[] }) {
  const also = (o.css ?? []).map((name) => join(o.root, "node_modules", ...name.split("/")));
  return {
    name: "radar-third-party-notices",
    apply: "build" as const,
    generateBundle(this: { getModuleIds(): IterableIterator<string>; emitFile(f: object): string }) {
      this.emitFile({ type: "asset", fileName: "THIRD-PARTY-NOTICES.txt", source: noticesText(bundled(this.getModuleIds(), also)) });
    },
  };
}
