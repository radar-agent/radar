### Added

- A workflow can start from a webhook: add a `core/webhook` node and run `radar flow webhook <workflow> <node>` for its URL and secret. Each delivery signed with the secret (as GitHub and Gitea sign theirs) starts a run, once by its id. A CloudEvents envelope keeps its own id, type, subject and time. What a webhook carries is sensitive by default, and Radar's log records only that it came.
- A git host's webhook is a typed event a workflow can start or wait on: `forge.hook`, with the host, the event and the repo.

### Changed

- The webhook listener (`hookPort`) starts within a minute of a workflow's first webhook secret, without a restart.
