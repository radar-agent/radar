### Fixed

- A ticket is never given two tracker issues. `radar new` and Radar's background filer could each file one for the same new ticket within seconds; now filing or linking a ticket's issue holds the ticket until it's done, the background filer waits until new work is 5 minutes old, and `radar issue create` refuses a ticket whose work already finishes an issue. A ticket titled with an issue's key (`ENG-45: …`) is linked to that issue instead of getting a new one, and an issue Radar filed that you replace by linking another is marked a duplicate of it and closed.

### Added

- A ticket can link several issues, and several tickets one issue, each link with a role (`finishes`, `part-of`, `context`) and a kind (`work-item`, `case`, `conversation`, `change`, `release`): `radar issue link <ticket> <key> [--role …] [--kind …]`, `radar issue unlink <ticket> [<key>]`. A PR closes an issue only when it's the last open ticket finishing it, and never names a context link.
- Where a stream's issues go: `radar tracker set --stream <name> [--project "…"] [--milestone "…"] [--labels "a,b"]`, over its repo's setting. Repos take `--labels` too.
- `radar tracker set <repo> --moves tracker` for a tracker that moves its own issues as pull requests do (Linear's GitHub integration): Radar then only reads them.
- An issue Radar files has a summary for people (`--issue-body`, or the brief's first paragraph), the acceptance lines as a checklist, and the brief in a collapsed Agent notes section.
- Workers get their ticket's linked issues (description and latest comments, read again hourly) in their instructions, and may comment on those, and no others, with `radar issue comment <key> "…"`.
- A parent issue whose children's workflow has a deployed state closes once they're deployed, not merged.
