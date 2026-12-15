// A plugin's pages in Radar's web UI (`metadata.radar.pages`): an HTML file it builds or ships, and everything beside
// it. Each is served at /plugin-pages/<signature>/<plugin>/<page>/, a link only the signed-in UI hands out, with a
// sandbox policy that gives the page an origin of its own: it runs its scripts but can't use the person's session, so
// it can't call Radar's API or read another page.
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize, sep } from "node:path";
import type { Home } from "../lib/home.ts";
import type { Page } from "./manifest.ts";
import { dataDir, findPlugin, type Plugin } from "./plugins.ts";
import { expand, rootEnv } from "./requirements.ts";
import { commandWords } from "./runs.ts";

export const PAGE_PREFIX = "/plugin-pages/";

/** What a plugin page may do in its frame: run scripts, open links, download, use forms and dialogs; never its parent's
 *  origin. */
export const PAGE_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-forms allow-modals";

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
};

/** The folder a page is served from and its first file, or null for one outside the plugin and its data folder. */
export function pageFolder(home: Home, p: Plugin, page: Page): { dir: string; index: string } | null {
  const file = normalize(
    expand(page.file.startsWith("$") || page.file.startsWith("/") ? page.file : join(p.root, page.file), rootEnv(home, p)),
  );
  const within = [p.root, dataDir(home, p.name)].some((r) => file.startsWith(r + sep));
  return within ? { dir: dirname(file), index: basename(file) } : null;
}

export type PageView = Page & {
  /** Where the UI shows it, signed for this server. */
  url: string;
  /** Whether its refresh is running now. */
  refreshing: boolean;
  /** When its file last changed, or null when it hasn't been built yet. */
  builtAt: number | null;
  /** Why it can't be shown, or null. */
  problem: string | null;
};

export function pageViews(
  home: Home,
  p: Plugin,
  sign: (what: string) => string,
  refreshing: (words: string[]) => boolean = () => false,
): PageView[] {
  return (p.manifest.radar.pages ?? []).map((page) => {
    const f = pageFolder(home, p, page);
    const file = f ? join(f.dir, f.index) : null;
    const built = file && existsSync(file) ? statSync(file).mtimeMs : null;
    return {
      ...page,
      url: `${PAGE_PREFIX}${sign(`${p.name}/${page.name}`)}/${p.name}/${page.name}/`,
      builtAt: built === null ? null : Math.round(built),
      refreshing: page.refresh ? refreshing(commandWords(page.refresh)) : false,
      problem: !f
        ? `its file ${page.file} is outside the plugin and its data folder`
        : built === null
          ? page.refresh
            ? `not built yet (radar plugin refresh ${p.name} ${page.name})`
            : `not built yet: ${page.file} isn't there`
          : null,
    };
  });
}

/** A file of a page, or null (not found, not signed, or the plugin is off). */
export function pageFile(
  home: Home,
  sig: string,
  plugin: string,
  page: string,
  rel: string,
  sign: (what: string) => string,
): { body: Buffer; type: string } | null {
  const want = Buffer.from(sign(`${plugin}/${page}`));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const p = findPlugin(home, plugin);
  const def = p?.enabled ? p.manifest.radar.pages?.find((x) => x.name === page) : undefined;
  const f = p && def ? pageFolder(home, p, def) : null;
  if (!f) return null;
  const file = normalize(join(f.dir, decodeURIComponent(rel) || f.index));
  if (!(file === f.dir || file.startsWith(f.dir + sep))) return null;
  const at = existsSync(file) && statSync(file).isDirectory() ? join(file, "index.html") : file;
  if (!existsSync(at) || !statSync(at).isFile()) return null;
  return { body: readFileSync(at), type: MIME[extname(at).toLowerCase()] ?? "application/octet-stream" };
}
