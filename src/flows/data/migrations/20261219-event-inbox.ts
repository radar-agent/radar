// The inbox of typed events (docs/plans/workflow-language.md, "Arriving once"): each event a workflow can start or wake
// on, kept once by its source and id until its type's time to live, and where reading Radar's event log into it got to.
export default `
  CREATE TABLE wf_inbox (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT, -- the order it arrived in: where a trigger or a wait reads from
    source      TEXT NOT NULL,            -- radar, service:intercom
    id          TEXT NOT NULL,            -- unique within its source
    type        TEXT NOT NULL,            -- radar.ticket.created
    subject     TEXT NOT NULL DEFAULT '', -- what it's about: a ticket, a PR, a conversation
    ticket      TEXT,                     -- the ticket it's about, when it's one: a workflow's own tickets start nothing
    time        INTEGER NOT NULL,
    data        TEXT NOT NULL DEFAULT '{}', -- JSON
    expires_at  INTEGER NOT NULL,
    UNIQUE (source, id)
  );
  CREATE INDEX wf_inbox_type ON wf_inbox(type, seq);
  CREATE TABLE wf_cursors (
    name        TEXT PRIMARY KEY,         -- log: Radar's event log
    seq         INTEGER NOT NULL
  );
`;
