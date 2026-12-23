// A ticket's story (src/tasks/story.ts): its description for people, one row per section, each replaced whole when it
// changes. Notes (evidence that doesn't change the story) are `story_noted` events.
export default `
  CREATE TABLE ticket_story (
    ticket  TEXT NOT NULL,
    section TEXT NOT NULL,
    body    TEXT NOT NULL,
    by      TEXT NOT NULL,
    at      INTEGER NOT NULL,
    PRIMARY KEY (ticket, section)
  );
`;
