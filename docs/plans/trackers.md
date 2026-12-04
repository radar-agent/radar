# Plan: the team's issue tracker, and nothing internal in public

Status (2026-12-03): step 1 built (`src/forge/outbound.ts`, `branchName`, `stackedBody`, the trunk body); steps 2 and 3 proposed. Reviewed once, with the review folded in.

## The problem

Radar's ticket ids (`rd-…`) are for Radar and the person. A team working in the same repos can't open them, so every `rd-` in a pull request, a branch name or a commit message is noise to them, and the work isn't linked to the issue the team tracks it under. Today:

- **Branch names** carry the id (`radar/hoist-acme-forms-pdn37s`), set at the first claim and read-only, so a ticket can't take a branch name the team's tracker links (`eng-1234-fix-login`).
- **The PR body** starts from a template whose Ticket section names the Radar ticket when there's no issue, and some titles carry the id. A trunk's default PR body lists its tickets by id.
- **Nothing checks.** An instruction to leave ids out leaks now and then.
- **Workers can't read the issue.** The tracker is connected to the lead only, so a worker knows the issue only from the lead's summary in its brief.

What we want: outward-facing text (PR titles and bodies, review replies, reviews on other people's PRs, branch names, commit messages that get pushed) uses the team's tracker and its references, or plain readable names when there's no tracker. This holds in every repo. Radar's own ids stay inside Radar: tickets, trunks used to collect work, the inbox, the journal.

## The design

### A tracker, per repo

A repo names the issue tracker its team uses: `radar repo set my-app --tracker linear` (or `github`, `forgejo`, `gitea`, `jira:<site>`, `none`), with a default for every repo in config (`tracker`). Each tracker is one adapter in `src/trackers/`, like harnesses and forges, so nothing branches on a tracker's name:

```ts
type Tracker = {
  name: string; label: string;
  /** Its own references, as people paste them: ENG-1234, #123, owner/repo#123, PROJ-9, or the issue's URL. */
  parse(ref: string, repo: Repo): IssueRef | null;
  /** Title, URL, description, comments and the branch name the tracker suggests, through Radar's credential. */
  lookup(c: Ctx, ref: IssueRef): Promise<Issue>;
  /** The tracker's branch convention from the key and title (GitHub: 123-fix-login; Linear, Jira: eng-1234-fix-login). */
  branch(ref: IssueRef, title: string): string;
  /** What a PR body says so the tracker links the issue: closing ("Fixes ENG-1234") or not ("Part of OPS-42"). */
  links(issue: Issue, closes: boolean): string;
};
```

Adapters: **Linear** (GraphQL with the vault's `LINEAR_API_KEY`), **GitHub issues** (through the GitHub client Radar already has), **Forgejo and Gitea issues** (through the forge client), **Jira** (REST with an API token from the vault). GitLab follows the forge interface.

### A ticket's issue

Tickets get an `issue` field (`ENG-1234`, `#123`, a URL): `radar new "…" --issue ENG-1234`, or `radar patch ticket`. Given an issue, Radar looks it up once: the title fills an empty title, and the URL is kept on the ticket. A trunk takes one too (`radar trunk create --issue ENG-1234`).

**Closing or not.** A PR closes its issue on merge only when that's wanted. Trackers close on keywords ("Fixes …"), which is right for an engineering issue and wrong for a customer or umbrella issue that stays open until everything under it ships. So the reference is non-closing ("Part of …") unless the ticket says `--closes`, and a repo can set which of its tracker's teams or projects close by default (`closesFor: ["ENG"]`).

### Branch names

At the first claim, a ticket's branch is, in order:
1. the branch it was given (`branch` becomes settable until the first claim);
2. **the issue's branch, if another ticket for the same issue already has one.** One issue, one branch: rounds, step-backs and continuation tickets for an issue reuse it. A ticket that really needs its own (two independent PRs for one issue) is given `--own-branch` and gets the issue's branch with `-2`, `-3`;
3. the tracker's convention from the issue key and title (`eng-1234-fix-login`). This is the default because it's stable and carries no one's name; any branch containing the key links in Linear, GitHub and Jira alike;
4. the tracker's own suggested name, when the repo asks for it (`branchStyle: "tracker"`): Linear's carries the assignee's username and changes when the issue is reassigned or renamed, so it's opt-in;
5. with no issue: the repo's prefix and a few words of the title (`radar/hoist-acme-forms`), with `-2`, `-3` when taken. No internal id.

A trunk created for an issue takes the issue's branch, so the work collected on it goes out under the issue. Branches that exist keep their names.

### Nothing internal goes out

One check, `outbound(text)`, finds Radar's ids (`rd-…`, `ask-…`, `f-…`) and refuses, naming where it found them:
- PR titles and bodies, when opened or edited (the forge router, so every forge). An existing PR's title or body is judged only when something rewrites it, so old PRs keep their ids until then;
- review-thread replies, and reviews and comments Radar posts on other people's PRs (the text the team sees most);
- a new branch's name, on its first push;
- the messages of **new** commits a push would add. A rebase gives every commit a new SHA, and open PRs carry old commits like `fix(rd-a1b2c3): …`; refusing those would block every shepherd rebase. So a commit whose patch is already on the remote branch or the PR's previous head (`git cherry`, by patch id) isn't judged: only new work is.

It runs in `forgePush` and the forge router, the two places everything outward passes, so no caller can skip it. The refusal says what to do: refer to the issue, or to another PR by its link.

### What the worker is told, and can read

- The worker's prompt names the issue, its URL and the line that links it, and says that ids stay inside Radar: PRs name the issue, and a stacked PR's parent by its PR link.
- `radar issue show [<ref>]` gives a worker the issue's description and comments (its own ticket's by default), read-only, through Radar's credential: the same for every harness, no tracker token in the agent's environment. Filing and updating issues stays the lead's.
- The default PR conventions' Ticket section is the issue, linked; with no issue, it's left out.

### Stacks and trunks

- A PR opened onto another PR's branch says so in its body, with the parent PR's link ("Stacked on #108"), added by the PR opener.
- A trunk's default PR body lists its work by title and issue, never by ticket id.

## Order

1. The check (`outbound`, with the rebase and existing-PR exemptions), the readable branch names without an id, and the trunk and stack bodies. Small, and it stops the leaks whatever else ships.
2. Trackers: the adapter interface, Linear and GitHub issues, the repo setting, the ticket's `issue` and `--closes`, one branch per issue, the worker's prompt, `radar issue show`. Before it ships: where the lead files a fix (which team or project by default, and when another), written as the lead's standing rule, not code.
3. Forgejo and Gitea issues, then Jira.

## Decisions

- **Per repo, with a default**, because one person's repos often mix a team's product (Linear) and an open-source project (GitHub issues).
- **All outward text, every repo.** Radar's ids never leave Radar, whether or not a repo has a tracker.
- **Workers read the issue through Radar** (`radar issue show`), not by getting the tracker's MCP server: it works on every harness, and the credential stays with Radar.
- **The check refuses rather than rewrites.** Silently removing an id leaves a sentence that no longer makes sense.
- **One branch per issue**, reused across the tickets that work on it; a second branch only when asked for.
- **The convention's branch name, not the tracker's suggestion**, by default: stable, and no person's name on it.
- **Non-closing references by default**; closing is per ticket or per team.
- **Only new work is judged.** Rebased commits and untouched PRs keep what they already say.
