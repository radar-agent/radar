import { createGetUrl } from "fumadocs-core/source";

export const appName = "Radar";
export const siteUrl = "https://radar-agent.dev";
export const tagline = "You decide what matters. Radar runs the rest.";
export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";

/** Where the pages live in the repo, for "edit on GitHub" links: docs/site/, beside the code they describe. */
export const gitConfig = {
  user: "radar-agent",
  repo: "radar",
  branch: "main",
  contentDir: "docs/site",
};
export const githubUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;
/** The package people install; `radar` is the command it brings. */
export const npmPackage = "radar-agent";
export const npmUrl = `https://www.npmjs.com/package/${npmPackage}`;

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.png"];
  return { segments, url: getImageUrl(segments, page.locale) };
}

/** A page's Markdown, at the clean URL scripts/postbuild.ts copies it to: /docs/x.md (the index is /docs.md). */
export const markdownUrlOf = (url: string) => `${url}.md`;
