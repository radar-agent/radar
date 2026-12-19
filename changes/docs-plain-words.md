### Changed

- The docs, the home page and the README are rewritten in plain, spoken English. Every page is built around one idea: describe the type of work you want Radar to do, and Radar builds a custom workflow for you. Long sentences are split, lists of things are bullets, and each page says what it's about without restating the whole product. The grey subtitle under each page title is gone, and each page has a one-line summary for search and link previews instead. `node scripts/docs/check-prose.ts` lists the long, comma-heavy sentences that are left.

### Fixed

- Several pages said things the code doesn't do. A usage limit with no reset time, or a lost login, holds work for longer each time it's hit (up to 8 hours and 2 hours), not for a fixed time. A workflow that reads a step which runs on only some paths is saved with a warning, not refused. A trigger's `max` counts the last 24 hours, not the calendar day. Issue tracker changes are retried for about an hour, not over hours. You can always start a test that widens a role yourself, whatever the autonomy ceiling. The full list of Radar's agent tools is `radar tools list`.
