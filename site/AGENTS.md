# The docs site (radar-agent.dev)

Fumadocs on React Router, built fully static and served by Cloudflare Workers static assets. The plan, and why each choice was made, is `docs/plans/docs.md`. This folder is its own pnpm root, apart from Radar's workspace: install with `pnpm --dir site install`, run with `pnpm --dir site dev`, build with `pnpm --dir site build`.

## Where things are

| What | Where |
|---|---|
| The pages (MDX), and their order (`meta.json`) | `docs/site/`, outside this folder, beside the code they describe |
| The reference generated from Radar's code, the harness list, the per-harness quickstarts, the static files | `scripts/docs/generate.ts` (runs before every build; writes `.generated/`, `public/` and `docs/site/quickstart/<harness>.mdx`, all gitignored) |
| Brand assets | `assets/` at the repo root; site-only ones in `assets/docs/`. Copied into `public/` at build: add them there, never in `public/` |
| Static files that aren't assets (`_headers`, `robots.txt`) | `static/` |
| The theme: colours, fonts, the plot-label and plot-grid utilities | `app/app.css` |
| The harness selector (`<HarnessTabs>`, `<Harness>`, `<HarnessPicker>`) | `app/components/harness.tsx` |
| Other page components (`<Output>`, `<Diagram>`, `<Screenshot>`, Steps, Cards, Callout) | `app/components/mdx.tsx` |
| Screenshots of the web UI (the landing page's showcase, `<Screenshot src="home.webp" …/>` in pages) | `assets/docs/screenshots/`, taken from a demo home that `scripts/docs/demo-home.ts` fills |
| Markdown for agents (`/docs/x.md`, `llms.txt`) | `app/lib/source.ts` (`toAgentMarkdown`, `llmsIndex`) |
| After the build: clean `.md` URLs, `404.html`, the sitemap, and the link, anchor and llms.txt checks | `scripts/postbuild.ts` |
| Hosting | `wrangler.jsonc`; deployed by `.github/workflows/docs.yml` |

## Rules

- **A page belongs to a section**: a folder in `docs/site/` (Getting started, Core concepts, Using Radar, Automation, Integrations, Scaling up, Recipes, Operating Radar, Reference, Internals), listed in that folder's `meta.json`. Its `title` is the short name the sidebar shows ("Workstreams", "The review gate"); its `##` headings make the "On this page" pane, so give every page a few. A section's `icon` must be one of the names in `ICONS` (`app/lib/source.ts`), which imports each icon on its own to keep the page small.
- **Harness-specific steps go in `<HarnessTabs>`**, one `<Harness name="…">` per harness Radar has. The build fails if one is missing or names a harness Radar doesn't have. Leave a blank line inside each block so its Markdown renders.
- **Every page stays readable as Markdown.** A new component needs a rule in `toAgentMarkdown`, or agents read its tag.
- **Expected output is real output.** Run the command with `RADAR_HOME=<scratch dir>` and paste what it prints; mark anything a model says as varying.
- **Link settings to the reference**: `/docs/reference/config#<setting, lowercased>`. `check-snippets.ts` checks the setting exists; `postbuild.ts` checks every internal link and anchor.
- **Screenshots come from the demo home, never a real one.** `RADAR_HOME=<empty dir> node scripts/docs/demo-home.ts` fills a home with a fictional operation (it refuses `~/.radar`); run `radar ui` against it, capture at 1440×900, dark, device scale 2, and save WebP under 250 KB. Check each one for anything real (a hostname, a login, a path) before it's committed.
- **Dark is the default theme**, in Radar's palette (`--color-radar-*`). Use `fd-*` colours in pages so both themes work; the landing page's hero is dark in both.

Fumadocs changes quickly; check its docs rather than memory:

- Writing pages: https://fumadocs.dev/docs/react-router/markdown.md
- Organizing pages and folders: https://fumadocs.dev/docs/react-router/page-conventions.md
- Customizing the UI: https://fumadocs.dev/docs/react-router/guides/customize-ui.md
- Theme and colors: https://fumadocs.dev/docs/ui/theme.md
- Upgrading (all `fumadocs-*` packages together, exact versions): https://fumadocs.dev/docs/react-router/upgrade.md
