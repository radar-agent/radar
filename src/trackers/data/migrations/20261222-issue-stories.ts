// Issues that tell their ticket's story (docs/plans/ticket-stories.md): Radar rewrites the description of an issue it
// filed as the story changes, and comments each note. `described` is the description as the tracker read it back after
// Radar last wrote it, so a person's edit since is seen; `kept` is 1 once one was, and Radar then leaves the
// description to people (radar issue describe --force takes it back). `text` is what a queued comment says.
export default `
  ALTER TABLE ticket_links ADD COLUMN described TEXT;
  ALTER TABLE ticket_links ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE issue_moves ADD COLUMN text TEXT;
`;
