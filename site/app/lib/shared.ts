import { createGetUrl } from "fumadocs-core/source";

export const appName = "Radar";
export const siteUrl = "https://radar-agent.dev";
export const tagline = "Your agents, on any model and any machine, working on what matters most to you.";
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

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.png"];
  return { segments, url: getImageUrl(segments, page.locale) };
}

/** A page's Markdown, at the clean URL scripts/postbuild.ts copies it to: /docs/x.md (the index is /docs.md). */
export const markdownUrlOf = (url: string) => `${url}.md`;
