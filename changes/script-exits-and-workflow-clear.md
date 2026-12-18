### Fixed

- `radar workflow set <name> --clear <stage> --stage <stage>=<role>` replaces that stage's rules; it used to drop the new rules along with the old. Clearing a stage with no rules is refused, and `radar workflow set` names every stage a change stops binding, with the `radar workflow restore` that puts them back.

### Added

- A script role can pass work on by design: `exits: 2=handed-on` in its frontmatter (`radar role set <name> --exits 2=handed-on`) makes exit 2 hand the task to the next role in line, without reporting the script as failed.
