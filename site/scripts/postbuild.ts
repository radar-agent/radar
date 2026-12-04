// After `react-router build`: make the static output what Cloudflare serves, then check it. No dependencies.
//   1. Each page's Markdown, written by the prerender under /llms.mdx/docs/…, is copied to its clean URL (/docs/x.md).
//   2. /404/index.html becomes /404.html, the page Cloudflare serves for an unknown path (not_found_handling: 404-page).
//   3. sitemap.xml lists every page.
//   4. Checks, each failing the build: every page has its Markdown and social image; llms.txt names every page; every
//      internal link and #anchor in every page resolves.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "build", "client");
const SITE = "https://radar-agent.dev";
const problems: string[] = [];

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

// 1. Markdown at clean URLs.
const mdRoot = join(OUT, "llms.mdx");
const mdFiles = walk(mdRoot).filter((f) => f.endsWith(".md"));
for (const f of mdFiles) {
  const to = join(OUT, relative(mdRoot, f));
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(f, to);
}
rmSync(mdRoot, { recursive: true });

// 2. The not-found page.
const nf = join(OUT, "404", "index.html");
if (existsSync(nf)) {
  copyFileSync(nf, join(OUT, "404.html"));
  rmSync(join(OUT, "404"), { recursive: true });
} else problems.push("no 404 page was prerendered (/404)");

// The pages: every index.html, as its URL.
const html = walk(OUT).filter((f) => f.endsWith(".html") && !f.endsWith("404.html") && !f.endsWith("__spa-fallback.html"));
const urlOf = (f: string) => `/${relative(OUT, f).replace(/(^|\/)index\.html$/, "")}`.replace(/\/$/, "") || "/";
const pages = html.map(urlOf).sort();

// 3. The sitemap.
writeFileSync(
  join(OUT, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .map((u) => `  <url><loc>${SITE}${u === "/" ? "/" : u}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
);

// 4. Checks.
const llms = readFileSync(join(OUT, "llms.txt"), "utf8");
for (const u of pages.filter((p) => p.startsWith("/docs"))) {
  if (!existsSync(join(OUT, `${u}.md`))) problems.push(`${u}: no Markdown at ${u}.md`);
  if (!llms.includes(`${SITE}${u}.md`)) problems.push(`${u}: not listed in llms.txt`);
  const img = u === "/docs" ? "/og/docs/image.png" : `/og${u}/image.png`;
  if (!existsSync(join(OUT, img))) problems.push(`${u}: no social image at ${img}`);
}
for (const f of ["llms-full.txt", "api/search", "favicon.svg", "_headers", "robots.txt"])
  if (!existsSync(join(OUT, f))) problems.push(`missing ${f}`);

const idsOf = new Map<string, Set<string>>();
const ids = (file: string) => {
  let s = idsOf.get(file);
  if (!s) {
    s = new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] as string));
    idsOf.set(file, s);
  }
  return s;
};
const fileFor = (path: string): string | null => {
  const p = path.replace(/\/$/, "");
  for (const c of [join(OUT, p, "index.html"), join(OUT, `${p}.html`), join(OUT, p)]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
};
for (const f of html) {
  const from = urlOf(f);
  for (const m of readFileSync(f, "utf8").matchAll(/\shref="([^"]+)"/g)) {
    const href = (m[1] as string).replace(/&amp;/g, "&");
    if (!href.startsWith("/") || href.startsWith("//")) {
      if (href.startsWith("#") && href.length > 1 && !ids(f).has(decodeURIComponent(href.slice(1))))
        problems.push(`${from}: no anchor ${href}`);
      continue;
    }
    if (href.startsWith("/assets/")) continue;
    const [path = "", hash] = href.split("#");
    const target = fileFor(decodeURIComponent(path.split("?")[0] ?? ""));
    if (!target) problems.push(`${from}: broken link ${href}`);
    else if (hash && target.endsWith(".html") && !ids(target).has(decodeURIComponent(hash)))
      problems.push(`${from}: no anchor #${hash} on ${path}`);
  }
}

if (problems.length) {
  console.error(`postbuild: ${problems.length} problem(s):\n${[...new Set(problems)].map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`postbuild: ${pages.length} pages, ${mdFiles.length} Markdown files, links and anchors check out`);
