# Changelog

All notable changes to Radar. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-04

### Added

- PR stages: every followed PR is sorted into ready to merge, approved but blocked (a failing check or a conflict), waiting on feedback (changes requested or open threads, bots' included), green and needing a reviewer, or other. The PRs page has a tab for each, and a "Your review" tab for PRs where your review is requested; `radar pr list --stage <stage>` and `radar pr list --review` filter the same way, and `radar pr show` names a PR's stage.
- Skills for the lead (planning, workstreams, roles, models, workers, landing, pull requests, settings, memory), loaded when needed with `radar skill <name>`. `radar skill list` shows them all, and `radar skill stats` shows how often each was loaded, by which roles, against how often each role started.
- Git host adapters: each forge (GitHub, Forgejo and Gitea, GitLab) is one adapter in its own folder under `src/forge/`, listed in `src/forge/registry.ts`; `src/forge/README.md` says how to write one.

### Changed

- A role has one description: what it's for, what it's best at and its limits. `--use-for` is gone (put it in `--description`); a role file with a `use_for` line reads it as the rest of its description, and its next edit writes them as one. The Roles page has one box for it.
- The lead's operating prompt is shorter: the how-to for each part of its job moved into skills.
- `radar pr adopt`, `show` and the other commands that take a PR's URL also take Forgejo's and Gitea's (`…/pulls/<n>`).

### Fixed

- GitHub reads are paged and batched, and a batch GitHub's gateway drops (a 502 or 504) is read again in halves, so following many PRs no longer times out.
- A followed PR's stored read keeps its mergeability, so a PR in conflict gets a round and a green one settles.

## [0.1.0] - 2026-12-04

The first public version of Radar.
