// Stories due a rewrite (src/stories/writer.ts): one row per ticket whose story something changed since the writer
// last wrote it. `since` and `last` are when the first and the latest of those changes happened; `moment` names the
// event that makes it ready at once (its PR opened, a step-back decided), else it waits for a quiet spell after `last`;
// `tries` and `next_at` space out a rewrite that failed.
export default `
  CREATE TABLE story_due (
    ticket TEXT PRIMARY KEY,
    since INTEGER NOT NULL,
    last INTEGER NOT NULL,
    moment TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0
  );
`;
