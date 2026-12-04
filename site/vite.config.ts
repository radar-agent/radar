import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [fumadocsMdx(), tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
    // The pages are outside this folder (../docs/site), where there's no node_modules: resolve what their compiled
    // MDX imports from here.
    dedupe: ["react", "react-dom", "fumadocs-core", "fumadocs-ui", "fumadocs-mdx"],
  },
  // The pages live in ../docs/site and the generated reference in ./.generated: let Vite read the repo.
  server: { fs: { allow: [".."] } },
});
