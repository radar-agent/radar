// The fit module's routing (docs/plans/matching.md, step 3): the person's settings for it, each a key with its value
// as JSON, and who set it when.
export default `
  CREATE TABLE fit_settings (
    key         TEXT PRIMARY KEY,          -- routing | floors
    value       TEXT NOT NULL,             -- JSON
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
`;
