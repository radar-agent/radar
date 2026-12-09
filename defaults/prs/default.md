How pull requests are written here (Radar's default; a repo's own file in ~/.radar/prs/<repo>.md replaces it).

- Title: a conventional commit, scoped, naming the team's issue when there is one: `fix(api): refuse … (ABC-123)`.
- Never Radar's own ids (`rd-…`, `ask-…`, `f-…`): they mean nothing to the team, and Radar refuses to send them. Refer to the issue, or to another PR by its number or link.
- Body sections, in this order, under a screen in total:
  - **Issue**: the team's issue it closes or is part of, linked. Leave the section out when there's none.
  - **Why**: the problem, for someone who hasn't read the ticket.
  - **What**: what changed, file by file where it helps; behaviour changes and their side effects.
  - **Not done, and why**: siblings and adjacent defects left alone, each with its reason or follow-up.
  - **Screens**: for a change people see, before and after screenshots or a short recording, embedded as markdown images of the files you captured (`![After: …](/path/to/after.png)`; Radar uploads them). Never a file name with no picture. Leave the section out otherwise.
  - **Verify**: the commands run and their real output or counts. No "should pass".
  - **Out-of-band**: anything a person must do outside the code (a setting, a migration, a check).
  - **Follow-ups**: what this leaves for later.
- Nothing addressed to the person reviewing Radar's work ("I couldn't", "not verified by me"): that goes in the handoff. No AI attribution. One commit per logical change, each a conventional commit.
