### Added

- Folders whose files must land in order, such as database migrations: `radar repo set <repo> --ordered_paths db/migrations`. A pull request that adds one sorting before a file its base already has no longer reads as ready to merge, even though your git host merges it cleanly. It counts as a conflict with its base, and its next round rebases it and renames the file.
