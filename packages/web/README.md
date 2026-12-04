# @radar/web

Radar's web UI. React 19, [shadcn/ui](https://ui.shadcn.com) components (in `src/components/ui`, ours to edit) on Radix, Tailwind v4, TanStack Query. It has no theme of its own: `radar ui` serves `/theme.css`, generated from your style's design tokens (`radar style …`), and every component reads those variables. Change the style and the whole UI follows. Radar's own style (`defaults/styles/radar.tokens.json`) is the docs site's look. Charts take their series colours from `--color-chart-1…8` (Tailwind: `bg-chart-1`), in order, never hard-coded; `plot-label` and `plot-grid` are the docs site's "radar plot" touches. Where a ticket stands has its own colours, `--color-status-queued`, `working`, `waiting`, `done` and `failed` (from `color.status.*`), reserved for status and never a chart series. The work graph (`components/WorkGraph.tsx`) is React Flow with ELK's layout in a Web Worker, loaded only on the pages that draw it.

`pnpm build:web` (from the repo root) builds it into `ui/`, which `radar ui` serves. Published packages ship it built.

## Working on it

```sh
RADAR_UI_TOKEN=dev radar ui          # terminal 1: the API, with a fixed token instead of a random one
RADAR_UI_TOKEN=dev pnpm dev:web      # terminal 2: Vite with live reload on http://localhost:5173
```

Vite forwards `/api` and `/theme.css` to `radar ui` (set `RADAR_UI_URL` if it isn't on port 7420), sending the token as the session cookie. Only use a fixed token on your own machine.

- `src/pages/`: one file per screen. `src/lib/api.ts`: the API and its types. `src/lib/router.ts`: hash routes.
- Data is fetched with TanStack Query; `src/lib/live.ts` refetches when Radar's event log moves (server-sent events).
- Markdown arrives rendered and escaped by the server; render it with `<Markdown html=…>`, never by hand.
