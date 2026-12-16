// A PR's round guidance (src/prs/guidance.ts): what the lead or the person wrote for its rounds, kept apart from
// Radar's reads until a model's round uses it (ended 'used') or an edit of the brief takes it out ('withdrawn').
export default `
  CREATE TABLE round_guidance (
    id        INTEGER PRIMARY KEY,
    pr        TEXT NOT NULL,
    text      TEXT NOT NULL,
    by        TEXT NOT NULL,
    at        INTEGER NOT NULL,
    scope     INTEGER NOT NULL DEFAULT 1,
    ended_at  INTEGER,
    ended_how TEXT,
    ended_by  TEXT
  );
  CREATE INDEX round_guidance_pr ON round_guidance (pr, ended_at);
`;
