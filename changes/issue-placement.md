### Added

- Each issue Radar files sits where the team looks for it: in its project, in a milestone, with its labels, under its parent. The project comes from the ticket's own place (`radar issue place <ticket> --project "…"`), then its parent's, its workstream's, the work it was found from, and its repo's. A milestone comes with it, or from a `release:<name>` label. Plan passes give tasks that ship together the same release, and Radar makes the milestone when the project has none by that name. Each issue also gets a label for its type of work (Bug, Feature, Improvement), where the tracker has one; `radar tracker set <repo> --type-labels "bug=Bug,…"` changes them.
- An epic gets its own issue once one of its tasks has one, and its tasks' issues go under it. Related work and the work something was found from are mirrored as related issues, beside blockers and parents.
- Blocks show in the tracker even when one side had no issue: work that blocks or waits on work with an issue gets one filed, so the issue shows as blocked. Research outside any repo files in the tracker of the work it blocks. Taking a block away with `radar unblock` takes it off the issues too.
- When a ticket's place changes (its own, its parent's, its workstream's or its repo's), Radar moves the issues it filed to match, children included. It never moves an issue a person put somewhere else, and never takes a label off. `radar tracker place <ticket>…|--all [--dry-run]` puts the issues Radar already filed where they belong now, and lists work that no project names.
- A customer's case: `radar new … --type epic --issue-team <key> [--issue-project "…"]` files an epic outside any repo as a case in that team. Its tasks' issues go in their repos' teams, under the case and in its project, and the case closes once all of them have, even in a tracker that closes its own issues.
- `radar tracker project "<name>" --team <key>` makes a project in the tracker. Only you can run it: Radar asks you when work has no project to go in.
- A `customer-request` starter workflow: each new customer conversation is triaged; a bug gets its root cause found and a feature request its options researched; either becomes a case, planned into parts that each run through the development loop under it, and a reply is drafted and queued for your OK once they ship. Anything else gets its answer researched and a reply drafted.
- In a workflow, an agent node can file its task under another (`parent`) with a story of its own (`story`), and a declared list of objects can name each object's `fields`, which its brief asks for and a map reads as `{item.<field>}`.

### Fixed

- In a repo whose tracker closes its own issues (`--moves tracker`), a parent issue now closes once all of its children have. It used to stay open.
