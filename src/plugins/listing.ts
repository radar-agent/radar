// How a plugin presents itself on the Plugins page and in a marketplace: its name, tagline, icon, links and what it's
// for. Read from `metadata.radar` first, then Codex's `interface` block, then Claude Code's own fields, so a plugin
// written for either harness lists well without saying anything for Radar.
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { CATEGORIES, IMAGE_TYPES } from "./manifest.ts";
import { inside, type Plugin } from "./plugins.ts";

export type Listing = {
  name: string;
  displayName: string;
  tagline: string;
  description: string;
  version: string | null;
  author: { name: string; url: string | null } | null;
  license: string | null;
  keywords: string[];
  category: string;
  /** Its accent colour, as CSS; null for Radar's own. */
  color: string | null;
  /** Its icon's path in the plugin, or null: the page draws one from its category and colour. */
  icon: string | null;
  screenshots: string[];
  useFor: string[];
  examples: string[];
  /** Labelled links: its homepage, repository, the author's page, and what it lists itself. */
  links: { label: string; url: string }[];
  privacy: string | null;
  /** Its README, if it has one: the how-to. */
  readme: string | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((x): x is string => x !== null) : []);
const web = (u: string | null) => (u && /^https?:\/\//.test(u) ? u : null);
const words = (name: string) => name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** A file the plugin names, if it's inside the plugin and there. */
function file(p: Plugin, rel: string | null): string | null {
  if (!rel) return null;
  const at = inside(p.root, rel);
  return at && existsSync(at) ? rel : null;
}

export const isImage = (rel: string) => IMAGE_TYPES.includes(extname(rel).toLowerCase());

export function listing(p: Plugin): Listing {
  const j = p.manifest.json;
  const r = p.manifest.radar;
  const codex = (j.interface && typeof j.interface === "object" ? j.interface : {}) as Record<string, unknown>;
  const author =
    typeof j.author === "string"
      ? { name: j.author, url: null }
      : j.author
        ? { name: j.author.name, url: web(j.author.url ?? null) }
        : str(codex.developerName)
          ? { name: str(codex.developerName) as string, url: null }
          : null;
  const repo = typeof j.repository === "string" ? j.repository : (j.repository?.url ?? null);
  const repoUrl = web(repo?.replace(/^git\+/, "").replace(/\.git$/, "") ?? null);
  const links: { label: string; url: string }[] = [];
  const link = (label: string, url: string | null) => {
    if (url && !links.some((l) => l.url === url)) links.push({ label, url });
  };
  link("Website", web(j.homepage ?? null) ?? web(str(codex.websiteURL)));
  link(repoUrl?.includes("github.com") ? "GitHub" : "Source", repoUrl);
  link(author?.name ?? "Author", author?.url ?? null);
  for (const [label, url] of Object.entries(r.links ?? {})) link(words(label), web(url));
  link("Privacy policy", web(str(codex.privacyPolicyURL)));
  link("Terms", web(str(codex.termsOfServiceURL)));
  const icon =
    file(p, r.icon ?? null) ?? file(p, str(codex.composerIcon)) ?? file(p, str(codex.logo)) ?? file(p, "icon.svg") ?? file(p, "icon.png");
  const readme = ["README.md", "readme.md", "README"].map((f) => join(p.root, f)).find((f) => existsSync(f));
  const description = p.description || str(codex.longDescription) || "";
  const category = str(r.category) ?? str(codex.category)?.toLowerCase() ?? "other";
  return {
    name: p.name,
    displayName: str(r.displayName) ?? str(codex.displayName) ?? words(p.name),
    tagline: str(r.tagline) ?? str(codex.shortDescription) ?? description.split(/(?<=\.)\s/)[0] ?? "",
    description,
    version: p.version,
    author,
    license: j.license ?? null,
    keywords: j.keywords ?? [],
    category: (CATEGORIES as readonly string[]).includes(category) ? category : "other",
    color: str(r.color) ?? str(codex.brandColor),
    icon: icon && isImage(icon) ? icon : null,
    screenshots: [...(r.screenshots ?? []), ...strs(codex.screenshots)].filter((s) => file(p, s) && isImage(s)),
    useFor: r.useFor ?? [],
    examples: r.examples ?? (str(codex.defaultPrompt) ? [str(codex.defaultPrompt) as string] : []),
    links,
    privacy: str(r.privacy),
    readme: readme ? readFileSync(readme, "utf8") : null,
  };
}
