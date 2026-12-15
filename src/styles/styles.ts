// A style as an output wears it: its tokens (tokens.ts), and beside them, in a folder of its name, what code can't say
// from tokens alone: `guide.md`, how things made in it look and read (layout, charts, tone), and `kit/`, files pasted
// into a self-contained page as they are (a stylesheet, a light/dark switch). `outputStyle` names the one anything people
// read is made in; agents are told about it and plugins' scripts get its paths (RADAR_STYLE_*).
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Home } from "../lib/home.ts";
import { resolveFile } from "../lib/layers.ts";
import { loadTokens, StyleError, toCss } from "./tokens.ts";

export type StyleFiles = {
  name: string;
  /** Its tokens file. */
  tokens: string;
  /** Its folder (guide and kit), or null when it has only tokens. */
  dir: string | null;
  guide: string | null;
  /** The kit's files, each a path; empty when it has none. */
  kit: string[];
};

function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((n) => {
      const p = join(dir, n);
      return n.startsWith(".") ? [] : statSync(p).isDirectory() ? filesIn(p) : [p];
    });
}

/** Where a style's parts are. Throws a StyleError for a style that isn't there. */
export function styleFiles(home: Home, name: string): StyleFiles {
  const t = resolveFile(home, "styles", `${name}.tokens.json`);
  if (!t) throw new StyleError(`no style ${name} (radar style list)`);
  const folder = join(dirname(t.path), name);
  const dir = existsSync(folder) && statSync(folder).isDirectory() ? folder : null;
  const guide = dir && existsSync(join(dir, "guide.md")) ? join(dir, "guide.md") : null;
  return { name, tokens: t.path, dir, guide, kit: dir ? filesIn(join(dir, "kit")) : [] };
}

/** Writes the style's tokens as CSS variables to a file a script can inline, and returns its path. */
export function styleCssFile(home: Home, name: string): string {
  const file = join(home.root, "cache", "styles", `${name}.css`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, toCss(loadTokens(home, name)));
  return file;
}

/** What a plugin's script gets to make things in the style: its name, its CSS variables, its guide and kit. Empty when
 *  the style isn't there, so a missing style never stops a script. */
export function styleEnv(home: Home, name: string): Record<string, string> {
  try {
    const f = styleFiles(home, name);
    return {
      RADAR_STYLE: name,
      RADAR_STYLE_CSS: styleCssFile(home, name),
      ...(f.dir ? { RADAR_STYLE_DIR: f.dir } : {}),
      ...(f.guide ? { RADAR_STYLE_GUIDE: f.guide } : {}),
      ...(f.kit.length ? { RADAR_STYLE_KIT: join(f.dir as string, "kit") } : {}),
    };
  } catch {
    return {};
  }
}

/** The part of an agent's prompt that says how what people read looks. */
export function styleSection(home: Home, name: string): string {
  let f: StyleFiles;
  try {
    f = styleFiles(home, name);
  } catch {
    return "";
  }
  return [
    "## How what people read looks",
    `Anything you make for people to look at (a page, a report, a chart, slides, a document) is made in the ${name} style. Use its colours and type, never ones of your own: \`radar style css ${name}\` prints them as CSS variables.`,
    f.guide ? `Read its guide before you design anything: ${f.guide}.` : "",
    f.kit.length
      ? `Paste its kit into a page as it is, never retyped: ${f.kit.map((k) => k.slice((f.dir as string).length + 1)).join(", ")} (in ${f.dir}).`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
