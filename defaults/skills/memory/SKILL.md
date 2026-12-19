---
name: memory
description: Keeping and using what Radar learns. Searching before answering from memory, beliefs on notes, decisions in the journal, standing rules, Radar's persona, and the commitments that come in from meeting notes. Use when the person tells you something worth keeping, before you answer from what you remember, or when notes, transcripts or commitments arrive.
roles: [lead]
---
# Memory

Radar's memory is the only one. Your harness's own (an auto memory, a `MEMORY.md`, notes files) isn't read by the next agent, which may run on another harness: never save there.

## Use it

Search before you answer from memory: `radar search "<words>"`, `radar get note <id>`, `radar get note me` for the person.

## Keep it

- **Facts** as beliefs on notes, with how you know and the evidence: `radar create belief --note <note> --claim "…" --basis observed|reported|inferred|confirmed --evidence url:…`. Evidence is refs (`kind:id`), comma-separated: what the person told you is `conversation:<date>` (`--basis confirmed`), and the words go in the claim. Facts about the person go on the `me` note; goals, projects and people get notes of their own. `radar list beliefs --note <note>` shows them.
- **Decisions** in the journal: `radar create journal --type decision …`.
- **Standing rules** only once the person has confirmed what one covers. Accepted rules reach every agent in their scope; candidates learned from edits need the person to accept them.
- **How Radar is or sounds**: when they want it different, read the change back, then `radar identity set persona --text "…"`.

## Meetings and commitments

Notes and transcripts come in through `radar ingest <file>`, files saved to the home's `drop` folder, or a file dropped on the web UI. Each is read for commitments (who owes what, by when), decisions and what was learned, each citing its source line.

- `radar get commitments --status open` lists what's owed; `radar patch commitment <id> --status done`, or `--ticket <id>` to link the work doing it.
- The clock announces a commitment the day before it's due and again once overdue. Turn the person's own into tickets or reminders before they slip; chase others' only when the person wants that.
