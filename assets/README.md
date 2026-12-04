# Assets

- `radar-logo.svg`: the logo. Radar O'Reilly's round glasses, each lens a radar scope: one sweeping, one with a contact. Radar designed it itself.
- `radar-icon.svg`: the single scope, for favicons and small spaces.
- `radar-banner.png`: a 1500 x 500 profile header in the logo's palette (#070808, #141616, #4BE592): a sweeping scope with one bright contact, stencilled "4077th Pull Request Unit".
- `radar-background.png`: a 2880 x 1800 page background: a plotting table, one huge scope centred off the bottom-left corner, with faint range rings, bearings and five friendly contacts (Choppers inbound, Coffee run, Friday deploy, Standup 0900, Unknown, probably fine). Quiet on purpose, so the banner and avatar lead.

Made for the docs site (radar-agent.dev), in `docs/`. The site's build copies these and the two SVGs above into `site/public/` (scripts/docs/generate.ts), so each has one copy, here:

- `docs/how-radar-works.svg`: the "How Radar works" diagram, drawn as a plot in the logo's palette (1200 x 680).
- `docs/radar-background.jpg`: `radar-background.png` as a JPEG for the web (the landing page's backdrop).
- `docs/apple-touch-icon.png`: `radar-icon.svg` at 180 x 180, for phones' home screens.

The two SVGs are plain SVG (no scripts or external references) on a dark ground, so they work on light and dark backgrounds. Licensed with the rest of the project (Apache License 2.0).
