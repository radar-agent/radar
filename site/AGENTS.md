# The docs site (radar-agent.dev)

Fumadocs on React Router, built fully static and served by Cloudflare Workers static assets. The plan, and why each choice was made, is `docs/plans/docs.md`. This folder is its own pnpm root, apart from Radar's workspace: install with `pnpm --dir site install`, run with `pnpm --dir site dev`, build with `pnpm --dir site build`.

## Where things are

| What | Where |
|---|---|
| The pages (MDX), and their order (`meta.json`) | `docs/site/`, outside this folder, beside the code they describe |
| The reference generated from Radar's code, the harness list, the per-harness quickstarts, the static files | `scripts/docs/generate.ts` (runs before every build; writes `.generated/`, `public/` and `docs/site/quickstart/<harness>.mdx`, all gitignored). The command reference is read from `radar help`, so it holds core's commands and every listed module's (`src/cli/modules.ts`); `check-snippets.ts` loads the same list. A module taken out drops its commands from both, and a page naming one then fails the snippet check |
| Brand assets | `assets/` at the repo root; site-only ones in `assets/docs/`. Copied into `public/` at build: add them there, never in `public/` |
| Static files that aren't assets (`_headers`, `robots.txt`) | `static/` |
| The theme: colours, fonts, the plot-label and plot-grid utilities | `app/app.css` |
| The harness selector (`<HarnessTabs>`, `<Harness>`, `<HarnessPicker>`) | `app/components/harness.tsx` |
| Other page components (`<Output>`, `<Diagram>`, `<Screenshot>`, Steps, Cards, Callout) | `app/components/mdx.tsx` |
| Screenshots of the web UI (the landing page's showcase, `<Screenshot src="home.webp" …/>` in pages) | `assets/docs/screenshots/`, written by `scripts/screenshots.ts` (`pnpm --dir site screenshots`) from a demo home that `scripts/docs/demo-home.ts` fills |
| The landing page's recorded run and shadow comparison (`<Replay />`, `<ShadowCompare />`) | `app/data/replays.json`, written by `scripts/docs/replays.ts` (`node scripts/docs/replays.ts`), which runs a fictional shop's workflow and Radar's development loop in shadow through the real engine in a scratch home |
| The README's animations | `assets/docs/gifs/`, recorded from the landing page's components by `scripts/gifs.ts` (`pnpm --dir site gifs` while `pnpm --dir site dev` runs; `--url` for another address) |
| Markdown for agents (`/docs/x.md`, `llms.txt`) | `app/lib/source.ts` (`toAgentMarkdown`, `llmsIndex`) |
| After the build: clean `.md` URLs, `404.html`, the sitemap, and the link, anchor and llms.txt checks | `scripts/postbuild.ts` |
| Hosting | `wrangler.jsonc`; deployed by `.github/workflows/docs.yml` |

## Rules

- **Write with the `writing-docs` skill** (`.claude/skills/writing-docs/SKILL.md`): what Radar is, how a page is layered (what it does for you, an example, how it works, the details), the words to explain or avoid, and the two tests every page passes.
- **A page belongs to a section**: a folder in `docs/site/` (Getting started, Core concepts, Using Radar, Automation, Integrations, Scaling up, Recipes, Operating Radar, Reference, Internals), listed in that folder's `meta.json`. Its `title` is the short name the sidebar shows ("Workstreams", "The review gate"); its `##` headings make the "On this page" pane, so give every page a few. A section's `icon` must be one of the names in `ICONS` (`app/lib/source.ts`), which imports each icon on its own to keep the page small.
- **Harness-specific steps go in `<HarnessTabs>`**, one `<Harness name="…">` per harness Radar has. The build fails if one is missing or names a harness Radar doesn't have. Leave a blank line inside each block so its Markdown renders.
- **Every page stays readable as Markdown.** A new component needs a rule in `toAgentMarkdown`, or agents read its tag.
- **Expected output is real output.** Run the command with `RADAR_HOME=<scratch dir>` and paste what it prints; mark anything a model says as varying.
- **Link settings to the reference**: `/docs/reference/config#<setting, lowercased>`. `check-snippets.ts` checks the setting exists; `postbuild.ts` checks every internal link and anchor.
- **Screenshots are generated, never taken by hand.** When the web UI changes, build it and take them all again: `pnpm build:web && pnpm --dir site screenshots` (or `--build` to build first, `--only home,inbox` for some). The script fills a new scratch home with `scripts/docs/demo-home.ts`, serves `ui/` from it with `radar ui` (from `src/`), and drives headless Chromium through its `SHOTS` list at 1440×900, device scale 2, dark, writing WebP under 250 KB into `assets/docs/screenshots/`. `--list` names every shot and what it shows. Look at each one it writes before you commit it.
  - **If a Radar you use runs from this checkout**, don't rebuild its `ui/`: take them from a worktree (`git worktree add <dir> HEAD`, `pnpm install --frozen-lockfile` and `pnpm build:web` there) with `--root <dir>`. The worktree's own `scripts/docs/demo-home.ts` and `src/` are what run, so copy in uncommitted changes to them first.
- **Recorded runs and GIFs are generated too.** After changing the replay workflow, the engine or the step-back rules, run `node scripts/docs/replays.ts` again; after changing `<Replay />`, `<Checkpoints />`, `<PlugBoard />` or `<ShadowCompare />`, record the GIFs again with `pnpm --dir site gifs`. Look at each before you commit it.
  - **To add a shot**, add an entry to `SHOTS` in `scripts/screenshots.ts`: its `name` (the file), what it `shows`, the hash `route` (or one built from a ticket's title, as ids change every run), and optionally `theme`, a taller window (`height`), `waitFor`, `steps` (click, fill, hover, press, scroll, wait) and a `crop` (selectors whose box it keeps, `pad`, a cut-off `height`; `card("Title")` names a card by its title). `--serve` leaves the demo's UI running to find what to frame.
  - **When a shot needs a state the others mustn't show** (a held workstream, a connection at its usage limit), give it a `scene`: one entry in `SCENES` in `scripts/docs/demo-scenes.ts`, set on just before the shot and taken off just after, each way through Radar's own functions (`RADAR_HOME=<a demo home> node scripts/docs/demo-scenes.ts <scene> on|off`; it refuses any home the demo script didn't make). A shot whose own steps change state (making a join code) goes last in `SHOTS`, so no shot after it shows the change.
  - **When a shot needs data the demo lacks**, add it to `scripts/docs/demo-home.ts` through Radar's own functions, as the rest is: fictional names, `acme/*` repos, `@example.com` emails, times relative to now. Keep the demo passing every invariant: `RADAR_HOME=<its home> node src/cli/main.ts eval invariants --since all`.
  - **Nothing real gets in.** The UI runs against the scratch home only, with a fictional host name (`studio.local`) and login, fake harness commands that report themselves logged in, and a fake Herdr, so the shots match on any machine. Every page is checked before it's captured: a shot fails if it shows this machine's login, host name or home folder, your git name, this machine's network addresses, or an email outside `example.com`.
- **Dark is the default theme**, in Radar's palette (`--color-radar-*`). Use `fd-*` colours in pages so both themes work; the landing page's hero is dark in both.

Fumadocs changes quickly; check its docs rather than memory:

- Writing pages: https://fumadocs.dev/docs/react-router/markdown.md
- Organizing pages and folders: https://fumadocs.dev/docs/react-router/page-conventions.md
- Customizing the UI: https://fumadocs.dev/docs/react-router/guides/customize-ui.md
- Theme and colors: https://fumadocs.dev/docs/ui/theme.md
- Upgrading (all `fumadocs-*` packages together, exact versions): https://fumadocs.dev/docs/react-router/upgrade.md
