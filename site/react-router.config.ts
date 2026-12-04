import { glob } from "node:fs/promises";
import type { Config } from "@react-router/dev/config";
import { createGetUrl, getSlugs } from "fumadocs-core/source";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { runnerImport } from "vite";
import { getPageImageUrl } from "./app/lib/shared";

const getUrl = createGetUrl("/docs");

// A fully static site: every page is listed here and written as HTML at build, with nothing served at runtime. Pages
// come from the files in docs/site/, not from links, so the per-harness quickstart pages (in no sidebar) are built
// too. /404 is built so Cloudflare has a not-found page to serve.
export default {
  ssr: false,
  async prerender({ getStaticPaths }) {
    const paths: string[] = [...getStaticPaths(), "/404"];

    for await (const entry of glob("**/*.{md,mdx}", { cwd: "../docs/site" })) {
      const slugs = getSlugs(entry);
      paths.push(getUrl(slugs), getPageImageUrl({ slugs }).url);
    }

    const { docsLlms } = (
      await runnerImport<typeof import("./app/lib/source")>("./app/lib/source.ts", {
        plugins: [fumadocsMdx()],
        resolve: { tsconfigPaths: true },
      })
    ).module;
    for (const path of await docsLlms.files()) paths.push(path === "/llms.txt" || path === "/llms-full.txt" ? path : `/llms.mdx${path}`);

    return [...new Set(paths)];
  },
} satisfies Config;
