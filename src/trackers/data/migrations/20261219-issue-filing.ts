// Links between tickets and the records other services hold (docs/plans/linked-work.md): any number per ticket, each
// with its kind (its place in the flow) and role (what the ticket's work does for it). Work marked internal moves to its
// own table. Also where a stream's issues go, the labels a repo's issues get, whether a repo's tracker moves issues
// itself, and who is filing or linking a ticket's issue now, so two never do at once.
export default `
  CREATE TABLE ticket_links (
    ticket      TEXT NOT NULL,           -- tickets.id
    service     TEXT NOT NULL,           -- the source that holds the record: linear
    key         TEXT NOT NULL,           -- the record as people write it: ENG-123
    kind        TEXT NOT NULL,           -- conversation | case | work-item | change | release
    role        TEXT NOT NULL,           -- finishes | part-of | context
    url         TEXT,
    title       TEXT,
    filed       INTEGER NOT NULL DEFAULT 0, -- 1: Radar filed the record for this ticket
    snapshot    TEXT,                    -- the record's text as last read (description, latest comments), for workers
    read_at     INTEGER,                 -- when the snapshot was read
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL,
    PRIMARY KEY (ticket, service, key)
  );
  CREATE INDEX ticket_links_record ON ticket_links(service, key);
  INSERT INTO ticket_links (ticket, service, key, kind, role, url, title, by, at)
    SELECT ticket, tracker, key, 'work-item', CASE closes WHEN 1 THEN 'finishes' ELSE 'part-of' END, url, title, by, at
    FROM ticket_issues WHERE key IS NOT NULL;
  CREATE TABLE ticket_internal (
    ticket      TEXT PRIMARY KEY,        -- tickets.id: work that has no issue, and why
    why         TEXT NOT NULL,
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  INSERT INTO ticket_internal (ticket, why, by, at)
    SELECT ticket, exempt, by, at FROM ticket_issues WHERE key IS NULL AND exempt IS NOT NULL;
  DROP TABLE ticket_issues;
  ALTER TABLE tracker_repos ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'; -- JSON [string]: labels every new issue gets
  ALTER TABLE tracker_repos ADD COLUMN moves TEXT NOT NULL DEFAULT 'radar'; -- radar | tracker: who moves issues as PRs do
  CREATE TABLE tracker_streams (
    stream      TEXT PRIMARY KEY,        -- streams.name
    project     TEXT,                    -- new issues of the stream's work go in this project (over the repo's), by name
    milestone   TEXT,                    -- and this milestone of it
    labels      TEXT NOT NULL DEFAULT '[]', -- JSON [string]: labels they get, beside the repo's
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  CREATE TABLE issue_claims (
    ticket      TEXT PRIMARY KEY,        -- tickets.id
    holder      TEXT NOT NULL,           -- who is filing or linking: the actor
    pid         INTEGER NOT NULL,        -- its process: a claim whose process is gone is free
    at          INTEGER NOT NULL,
    until       INTEGER NOT NULL         -- a claim past this is free, whatever its process
  );
`;
