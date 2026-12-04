# Channel: release notes and changelogs

Read by users who want to know one thing: what's different for me?

## Shape

- **Group by what the reader does with it**: new, improved, fixed, and changes they must act on (breaking changes, deprecations). The ones they must act on go first, with exactly what to do.
- **One line per change, written as the benefit**: "Exports now include archived projects", not "Refactored export query to join archive table".
- **The user's words, not the code's**: the screen, the setting, the command they know. Link the docs page for anything that needs more than a line.
- **Credit** contributors by their handle when the project does.
- **Version and date** at the top, in the project's format.

## Never

Internal ticket ids, refactors that change nothing for users, or the names of internal systems. Not every merged change is a release note.

## How it goes out

Output Markdown in the project's existing changelog format when the brief gives one (read it first).
