### Fixed

- A plan pass no longer files work that can't ship. The conductor refuses a new ticket in its batch whose title, brief or acceptance names Radar's ids, since those never go into its tracker issue or pull request. It also refuses one that reads like open work, an open pull request or something done in the last two weeks, unless the planner says how it differs. A new ticket with no repo takes the stream's, when the stream has one.

### Added

- The stream planner reads the open pull requests in its stream's repos.
- `radar connect slack` offers to check that Radar hears your DMs, and says what to change in the app when it doesn't.
- `radar doctor` warns when Radar has read Slack for three days without an error and nothing was said to it, with what to check.
