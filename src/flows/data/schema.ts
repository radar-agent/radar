// The flows module's own tables (MODULE_SCHEMA, src/data/schema.ts): every version of every flow, each run of one, each
// step a run took, the flows the person locked, and where each trigger has read to. Each migration runs once, in order.
// The list is frozen: a new migration is a file of its own in data/migrations/ (src/data/migrations/README.md).

export const FLOWS_MIGRATIONS: string[] = [
  // 1: flows' versions, their runs and the steps each run took.
  `
  CREATE TABLE flow_versions (
    name        TEXT NOT NULL,           -- lowercase words and dashes: ship-feature
    version     INTEGER NOT NULL,        -- 1, then one more on every change
    body        TEXT,                    -- JSON: the flow (src/flows/data/flow-versions.ts FlowBody); NULL: removed
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL,
    why         TEXT NOT NULL,           -- why it changed, as whoever changed it said
    PRIMARY KEY (name, version)
  );
  CREATE TABLE flow_runs (
    id          TEXT PRIMARY KEY,        -- 'fr-xxxxxx'
    flow        TEXT NOT NULL,
    version     INTEGER NOT NULL,
    body        TEXT NOT NULL,           -- JSON: the flow as it was when the run started; a later change never moves it
    parent      INTEGER,                 -- the flow_steps row, in another run, that started this one as its step
    title       TEXT NOT NULL,           -- what the run is for: each ticket step's title can use it
    brief       TEXT NOT NULL DEFAULT '',
    repo        TEXT,                    -- the repo its ticket steps work in, unless a step names its own
    stream      TEXT,
    by          TEXT NOT NULL,           -- who started it: its tickets are queued as them
    status      TEXT NOT NULL,           -- running | ended | stuck | stopped
    exit        TEXT,                    -- the end it reached (ended)
    why         TEXT,                    -- why it's stuck or was stopped
    steps       INTEGER NOT NULL DEFAULT 0, -- steps entered so far, held to the flow's maxSteps
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER
  );
  CREATE INDEX flow_runs_status ON flow_runs(status);
  CREATE TABLE flow_steps (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run         TEXT NOT NULL,           -- flow_runs.id
    step        TEXT NOT NULL,           -- the step's id in the run's flow
    ticket      TEXT,                    -- a ticket step's ticket
    child       TEXT,                    -- a flow step's run
    status      TEXT NOT NULL,           -- running | left
    left_on     TEXT,                    -- the state it left by
    next        TEXT,                    -- where it went: a step id, or end:<name>
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER
  );
  CREATE INDEX flow_steps_run ON flow_steps(run);
  CREATE INDEX flow_steps_ticket ON flow_steps(ticket);
  `,
  // 2: parallel steps' branches, approval steps' asks, typed outputs, a run's input and the trigger that started it;
  // locks; triggers.
  `
  ALTER TABLE flow_steps ADD COLUMN of INTEGER;   -- a branch's parallel step (flow_steps.id); NULL: a step of the run itself
  ALTER TABLE flow_steps ADD COLUMN branch TEXT;  -- a branch's name in its parallel step
  ALTER TABLE flow_steps ADD COLUMN ask TEXT;     -- an ask step's ask (asks.id)
  ALTER TABLE flow_steps ADD COLUMN output TEXT;  -- JSON: the values its worker reported, as its step's output declares
  ALTER TABLE flow_runs ADD COLUMN input TEXT NOT NULL DEFAULT '{}'; -- JSON: named values the run started with
  ALTER TABLE flow_runs ADD COLUMN trigger TEXT;  -- '<flow>#<n>': the trigger that started it; NULL: started by hand
  ALTER TABLE flow_runs ADD COLUMN pins TEXT NOT NULL DEFAULT '{}'; -- JSON: flow -> version, every flow it may run, fixed at its top run's start
  CREATE INDEX flow_steps_of ON flow_steps(of);
  CREATE TABLE flow_locks (
    name        TEXT PRIMARY KEY,        -- a flow only the person changes
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  CREATE TABLE flow_triggers (
    flow        TEXT NOT NULL,
    trigger     INTEGER NOT NULL,        -- its place in the flow's triggers, from 0
    first_seen  INTEGER NOT NULL,        -- when Radar first read it: a schedule counts from then, never a backlog
    last_seq    INTEGER NOT NULL DEFAULT 0, -- an event trigger: the newest event it has read
    last_due    INTEGER,                 -- a schedule: when it last fell due
    PRIMARY KEY (flow, trigger)
  );
  `,
];
