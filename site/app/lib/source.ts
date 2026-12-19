import { llms, loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";
import { BookOpen, ChartColumn, Cpu, FlaskConical, Lightbulb, MessagesSquare, Plug, Rocket, Server, Workflow, Wrench } from "lucide-react";
import { createElement } from "react";
import harnesses from "../../.generated/harnesses.json";
import { explainers } from "../components/mdx";
import { docsRoute, markdownUrlOf, siteUrl, tagline } from "./shared";

// The pages live in the repo's docs/site/, beside the code, so a change and its docs land in one pull request.
export const docs = defineDocs({
  dir: "../docs/site",
  docs: {
    async: true,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
});

/** The sidebar sections' icons, named by `icon` in each folder's meta.json. Imported one by one (not lucide's whole
 *  set), so the page carries only these. */
const ICONS = { BookOpen, ChartColumn, Cpu, FlaskConical, Lightbulb, MessagesSquare, Plug, Rocket, Server, Workflow, Wrench };

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
  icon: (name) => (name && name in ICONS ? createElement(ICONS[name as keyof typeof ICONS]) : undefined),
});

const labelOf = (name: string) => harnesses.find((h) => h.name === name)?.label ?? name;
const abs = (href: string) => (href.startsWith("/") ? `${siteUrl}${href}` : href);

/** A page's MDX as plain Markdown for agents: the site's components become what they mean in text. */
export function toAgentMarkdown(mdx: string): string {
  return mdx
    .replace(/^\s*<(HarnessPicker|RememberHarness)\b[^>]*\/>\s*$/gm, "")
    .replace(/^\s*<\/?(HarnessTabs|Steps|Step|Cards)>\s*$/gm, "")
    .replace(/^\s*<Harness name="([\w-]+)">\s*$/gm, (_, n: string) => `\n**With ${labelOf(n)}:**\n`)
    .replace(/^\s*<\/Harness>\s*$/gm, "")
    .replace(/^\s*<Output(?: title="([^"]*)")?>\s*$/gm, (_, t?: string) => `${t ?? "Output"}:`)
    .replace(/^\s*<\/Output>\s*$/gm, "")
    .replace(
      /<Card title="([^"]*)" href="([^"]*)">([\s\S]*?)<\/Card>/g,
      (_, t: string, h: string, d: string) => `- [${t}](${abs(h.startsWith("/docs") ? markdownUrlOf(h) : h)}): ${d.trim()}`,
    )
    .replace(/<Diagram src="([^"]*)" alt="([^"]*)" \/>/g, (_, src: string, alt: string) => `![${alt}](${abs(src)})`)
    .replace(
      /<Screenshot src="([^"]*)" alt="([^"]*)"(?: caption="([^"]*)")? \/>/g,
      (_, src: string, alt: string, caption?: string) => `![${alt}](${abs(`/screenshots/${src}`)})${caption ? `\n\n*${caption}*` : ""}`,
    )
    .replace(/^(#{1,6} .*?) \[#[\w-]+\]$/gm, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title}

Source: ${siteUrl}${page.url}

${page.data.description ? `> ${page.data.description}\n\n` : ""}${toAgentMarkdown(await page.data.getText("processed", { components: explainers }))}
`,
  // Links in llms.txt point at each page's Markdown at its clean URL (scripts/postbuild.ts puts it there).
  renderUrl: (item) => (/^\/.*\.(md|txt)$/.test(item.url) ? `${siteUrl}${item.url}` : `${siteUrl}${markdownUrlOf(item.url)}`),
});

/** /llms.txt: what Radar is, the page for an agent setting it up first, every page, and the quickstart per harness
 *  (those pages are in no sidebar, so the default index leaves them out). */
export async function llmsIndex(): Promise<string> {
  const index = (await docsLlms.index()).replace(/^# Radar\n+/, "");
  const quickstarts = harnesses
    .map(
      (h) =>
        `- [Quickstart with ${h.label}](${siteUrl}/docs/quickstart/${h.slug}.md): the quickstart, only the steps for ${h.label} (${h.support}).`,
    )
    .join("\n");
  return `# Radar

> ${tagline} Describe the work you want done, and Radar builds a workflow for it (a graph of steps done by AI agents, scripts and people, with the decisions between them) and runs it, including its own development loop, with agents on Claude Code, Codex, pi or Grok Build, on your machine. The npm package is radar-agent; the command is radar.

If you're an agent asked to install or configure Radar for someone, start with [Setting Radar up for someone](${siteUrl}/docs/getting-started/agents.md).
Every page is Markdown at its URL plus \`.md\`; all of them in one file: ${siteUrl}/llms-full.txt

${index.trim()}

## Quickstart for one agent

${quickstarts}
`;
}
