// Weighted tries (docs/plans/workflow-language.md, "Versions and experiments"): a share of a workflow's new runs sent
// to a candidate version beside its live one, and how each try ended.
export default `
  CREATE TABLE wf_tries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,            -- the workflow
    version     INTEGER NOT NULL,         -- the candidate
    against     INTEGER NOT NULL,         -- the live version when it started: what it's compared with
    share       INTEGER NOT NULL,         -- percent of new runs the candidate takes, 1 to 50
    why         TEXT NOT NULL,
    by          TEXT NOT NULL,
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER,                  -- NULL while it runs: one at a time per workflow
    ended       TEXT,                     -- promoted | stopped | guardrail | replaced
    ended_why   TEXT
  );
  CREATE INDEX wf_tries_name ON wf_tries(name, ended_at);
`;
