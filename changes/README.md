# Changes waiting for the next release

Each user-visible change adds its own file here instead of editing `CHANGELOG.md`, so pull requests never conflict over the changelog and merge in any order. `node scripts/release.ts` folds every file into the release's section of `CHANGELOG.md` and removes it.

Name the file after the change (`stream-defaults.md`, `pr-rerequest-review.md`). Write it as `CHANGELOG.md`'s own entries are written, under one or more of Keep a Changelog's sections (Added, Changed, Deprecated, Removed, Fixed, Security):

```markdown
### Fixed

- `radar ingest` reads each source once, so a file is no longer turned into the same commitments twice.
```

Write for the person reading the release notes: what they'll notice and what to do, one paragraph per entry.
