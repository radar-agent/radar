// The fit module's own tables (MODULE_SCHEMA, src/data/schema.ts): each ticket's profile, every time it was scored; the
// graded outcome of each ticket's work, per version of the label; and the frozen reference set. Each migration runs
// once, in order.

export const FIT_MIGRATIONS: string[] = [
  // 1: profiles, outcomes, the reference set.
  `
  CREATE TABLE fit_profiles (
    id          INTEGER PRIMARY KEY,
    ticket      TEXT NOT NULL,
    kind        TEXT NOT NULL,             -- a kind of work (WORK_KINDS): code, research, writing, review, planning, …
    facets      TEXT NOT NULL DEFAULT '{}', -- JSON {facet: 0..5}: the facets given; the rest count as their usual
    minutes     REAL,                      -- expert time, as given; NULL: not sized
    size        INTEGER,                   -- 10 x log2(minutes), 1..100; NULL: not sized
    difficulty  INTEGER NOT NULL,          -- 1..100, from the kind and the facets by the scorer
    scorer      TEXT NOT NULL,             -- the scorer's version: 'rubric-1'
    source      TEXT NOT NULL,             -- filed | rescored | plan:<ticket> (a plan that landed)
    by          TEXT NOT NULL,
    why         TEXT,
    at          INTEGER NOT NULL
  );
  CREATE INDEX fit_profiles_ticket ON fit_profiles (ticket, id);
  CREATE TABLE fit_outcomes (
    ticket      TEXT NOT NULL,
    label       TEXT NOT NULL,             -- the label's version: 'outcome-1'
    parts       TEXT NOT NULL,             -- JSON {part: 1 | 0 | 'pending' | null}; null: doesn't apply to this work
    facts       TEXT NOT NULL,             -- JSON: what the parts were read from (rounds, step-backs, the merge, a revert)
    grade       REAL NOT NULL,             -- 0..1 from the parts, a pending part counted as held
    pass        INTEGER NOT NULL,          -- 1: grade >= the label's pass mark
    pending     INTEGER NOT NULL,          -- 1: a part is still pending, so the grade may change
    route       TEXT,                      -- the configuration its first run was on
    runs        INTEGER NOT NULL,
    minutes     REAL,                      -- observed: its runs' time, all told
    ended_at    INTEGER NOT NULL,          -- when the ticket last ended (done or cancelled)
    seen_at     INTEGER NOT NULL,          -- the ticket's updated_at when it was graded: a change since regrades it
    graded_at   INTEGER NOT NULL,
    PRIMARY KEY (ticket, label)
  );
  CREATE INDEX fit_outcomes_pending ON fit_outcomes (label, pending);
  CREATE TABLE fit_reference (
    ticket      TEXT PRIMARY KEY,
    frozen_at   INTEGER NOT NULL,
    kind        TEXT NOT NULL,
    facets      TEXT NOT NULL,             -- JSON, as profiled when frozen
    difficulty  INTEGER NOT NULL,          -- as scored when frozen
    scorer      TEXT NOT NULL,
    size        INTEGER,
    title       TEXT NOT NULL,
    brief       TEXT NOT NULL,
    diff        TEXT,                      -- the accepted change: its PR, or branch@commit
    grade       REAL NOT NULL,
    pass        INTEGER NOT NULL,
    label       TEXT NOT NULL
  );
  `,
];
