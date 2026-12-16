// The trackers module's own tables (MODULE_SCHEMA, src/data/schema.ts): which tracker each repo's team uses, each
// ticket's issue (or why it has none), the issues each pull request names, the relations mirrored into a tracker, and
// the changes still to make there. Each migration runs once, in order.

export const TRACKERS_MIGRATIONS: string[] = [
  // 1: a repo's tracker, a ticket's issue, a PR's issues, mirrored relations and the queue of changes.
  `
  CREATE TABLE tracker_repos (
    repo        TEXT PRIMARY KEY,        -- repos.name
    tracker     TEXT NOT NULL,           -- the adapter's name: linear
    team        TEXT,                    -- where new issues are filed: a team's key (ENG); NULL: issues are only linked
    project     TEXT,                    -- and in this project, by name
    milestone   TEXT,                    -- and this milestone of the project, by name
    required    INTEGER NOT NULL DEFAULT 0, -- 1: every PR of the repo's own work names an issue, unless it's exempt
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  CREATE TABLE ticket_issues (
    ticket      TEXT PRIMARY KEY,        -- tickets.id
    tracker     TEXT NOT NULL,
    key         TEXT,                    -- ENG-123; NULL: the work is internal and has no issue (exempt says why)
    url         TEXT,
    title       TEXT,
    closes      INTEGER NOT NULL DEFAULT 1, -- 1: its PR closes the issue on merge; 0: names it only (an issue with children)
    exempt      TEXT,                    -- why it has no issue, as whoever said
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  CREATE INDEX ticket_issues_key ON ticket_issues(key);
  CREATE TABLE tracker_prs (
    repo        TEXT NOT NULL,
    head        TEXT NOT NULL,           -- the PR's branch
    tracker     TEXT NOT NULL,
    issues      TEXT NOT NULL,           -- JSON: [{ key, closes }], the issues its title and body name
    at          INTEGER NOT NULL,
    PRIMARY KEY (repo, head)
  );
  CREATE TABLE issue_links (
    tracker     TEXT NOT NULL,
    a           TEXT NOT NULL,           -- blocks: a blocks b; parent: a is b's parent
    kind        TEXT NOT NULL,           -- blocks | parent
    b           TEXT NOT NULL,
    at          INTEGER NOT NULL,
    PRIMARY KEY (tracker, a, kind, b)
  );
  CREATE TABLE issue_moves (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tracker     TEXT NOT NULL,
    key         TEXT NOT NULL,
    action      TEXT NOT NULL,           -- review | done | settle (close it once every child is done) | blocks | parent
    other       TEXT,                    -- blocks and parent: the issue it relates to
    why         TEXT NOT NULL,           -- what asked for it: "acme/app#42 opened"
    tries       INTEGER NOT NULL DEFAULT 0,
    next_at     INTEGER NOT NULL,        -- not tried before this
    last_error  TEXT,
    ended       TEXT,                    -- NULL: still to do; done | dropped | failed
    created_at  INTEGER NOT NULL,
    ended_at    INTEGER
  );
  CREATE INDEX issue_moves_due ON issue_moves(ended, next_at);
  `,
];
