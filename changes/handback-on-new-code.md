### Fixed

- A worker that started before Radar's code changed on disk hands back on the new code. Its review, push and pull request run in a fresh process, so a database change made by the upgrade no longer breaks them (a worker couldn't open its pull request after a migration renamed a table).
