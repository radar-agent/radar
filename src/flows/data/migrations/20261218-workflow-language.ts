// The workflow language's own tables (docs/plans/workflow-language.md): every version of every workflow, the aliases
// that say which version new runs take, each run, each node's run (an execution), and where each trigger has read to.
export default `
  CREATE TABLE wf_versions (
    name        TEXT NOT NULL,            -- lowercase words and dashes: support-triage
    version     INTEGER NOT NULL,         -- 1, then one more on every change
    doc         TEXT,                     -- JSON: the workflow/1 document; NULL: removed
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL,
    why         TEXT NOT NULL,            -- why it changed, as whoever changed it said
    hypothesis  TEXT,                     -- what the change should do to the workflow's numbers
    parent      INTEGER,                  -- the version it was changed from
    PRIMARY KEY (name, version)
  );
  CREATE TABLE wf_aliases (
    name        TEXT NOT NULL,
    alias       TEXT NOT NULL,            -- live: the version new runs take
    version     INTEGER NOT NULL,
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL,
    PRIMARY KEY (name, alias)
  );
  CREATE TABLE wf_runs (
    id          TEXT PRIMARY KEY,         -- 'wr-xxxxxx'
    workflow    TEXT NOT NULL,
    version     INTEGER NOT NULL,
    doc         TEXT NOT NULL,            -- JSON: the document it runs; a later change never moves it
    parent      INTEGER,                  -- the wf_execs row (a core/workflow node, in another run) that started it
    title       TEXT NOT NULL,
    brief       TEXT NOT NULL DEFAULT '',
    repo        TEXT,
    stream      TEXT,
    by          TEXT NOT NULL,            -- who started it: its tickets are filed, and its questions asked, as them
    status      TEXT NOT NULL,            -- running | ended | stuck | stopped
    ended_by    TEXT,                     -- the end it reached (ended)
    why         TEXT,                     -- why it's stuck or was stopped
    stuck_at    TEXT,                     -- the node it stuck at, which runs again when it's resumed
    input       TEXT NOT NULL DEFAULT '{}', -- JSON: the values it started with
    trigger     TEXT,                     -- the trigger node that started it; NULL: by hand or by another run
    steps       INTEGER NOT NULL DEFAULT 0, -- node runs started, held to the workflow's limits.steps
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER,
    forget_at   INTEGER,                  -- when its sensitive values are forgotten
    forgotten   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX wf_runs_status ON wf_runs(status);
  CREATE INDEX wf_runs_workflow ON wf_runs(workflow, started_at);
  CREATE TABLE wf_execs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run         TEXT NOT NULL,            -- wf_runs.id
    node        TEXT NOT NULL,            -- the node's id in the run's document
    scope       TEXT NOT NULL DEFAULT '', -- where it ran: '' at the top, 'build-loop#2' in a loop's second round, nested with /
    attempt     INTEGER NOT NULL DEFAULT 1,
    type        TEXT NOT NULL,            -- the node's type, with its major: core/agent@1
    status      TEXT NOT NULL,            -- running | ended | skipped | cancelled
    outcome     TEXT,                     -- the outcome it ended by
    inputs      TEXT NOT NULL DEFAULT '{}', -- JSON: where each input came from, never its value
    outputs     TEXT NOT NULL DEFAULT '{}', -- JSON: what it produced
    job         TEXT NOT NULL DEFAULT '{}', -- JSON: what it waits on (a ticket, a question, a run, a time)
    handoff     TEXT,                     -- what it handed on, in words
    error       TEXT,
    contract    TEXT,                     -- JSON: the contract's checks that failed, when it has one
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER
  );
  CREATE INDEX wf_execs_run ON wf_execs(run);
  CREATE INDEX wf_execs_running ON wf_execs(status) WHERE status = 'running';
  CREATE TABLE wf_triggers (
    workflow    TEXT NOT NULL,
    node        TEXT NOT NULL,            -- the trigger node's id
    state       TEXT NOT NULL DEFAULT '{}', -- JSON: what its type kept (where it read to, when it last fell due)
    PRIMARY KEY (workflow, node)
  );
`;
