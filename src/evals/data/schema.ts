// The evals module's own tables (MODULE_SCHEMA, src/data/schema.ts): the person's controls on what Radar may change
// about itself, the experiments it runs and the improvements they led to. Each migration runs once, in order. The list
// is frozen: a new migration is a file of its own in data/migrations/ (src/data/migrations/README.md).

export const EVALS_MIGRATIONS: string[] = [
  // 1: controls, experiments, improvements.
  `
  CREATE TABLE improve_controls (
    role    TEXT PRIMARY KEY,           -- a role, or '*' for every role without its own row
    level   INTEGER,                    -- 0 off, 1 propose, 2 apply; NULL: '*''s, else 2
    pinned  INTEGER NOT NULL DEFAULT 0, -- 1: Radar never changes this role's configuration (the person's routes stand)
    set_by  TEXT NOT NULL,
    set_at  INTEGER NOT NULL
  );
  CREATE TABLE improve_budget (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    share       REAL NOT NULL,          -- the share of each connection's use experiments may take, 0 to 1
    monthly_usd REAL,                   -- a cap a month on metered connections, in dollars; NULL: none
    set_by      TEXT NOT NULL,
    set_at      INTEGER NOT NULL
  );
  CREATE TABLE experiments (
    id          TEXT PRIMARY KEY,       -- 'exp-<n>'
    role        TEXT NOT NULL,
    task_type   TEXT NOT NULL,
    incumbent   TEXT NOT NULL,          -- the configuration it's tested against (harness/connection/model@effort)
    challenger  TEXT NOT NULL,
    status      TEXT NOT NULL,          -- running | won | lost | stopped
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER,
    why         TEXT,                   -- why it ended, in a line
    result      TEXT                    -- each arm's numbers when it ended (JSON: ArmStats by arm)
  );
  CREATE INDEX experiments_status ON experiments (status, role);
  CREATE TABLE improvements (
    id          TEXT PRIMARY KEY,       -- 'imp-<n>'
    experiment  TEXT,                   -- the experiment behind it, if any
    role        TEXT NOT NULL,
    task_type   TEXT NOT NULL,          -- a task type, or '*' for all of the role's work
    before      TEXT NOT NULL,          -- the configuration it replaces
    after       TEXT NOT NULL,          -- the configuration it puts first
    status      TEXT NOT NULL,          -- proposed | applied | replaced | reverted | rejected
    report      TEXT NOT NULL,          -- what was found, in numbers, as the person reads it
    at          INTEGER NOT NULL,
    ended_at    INTEGER,
    ended_by    TEXT,
    why         TEXT                    -- why it was reverted or rejected
  );
  CREATE INDEX improvements_role ON improvements (role, task_type, status);
  `,
  // 2: experiments on versions of a role (its prompt, description, skills, tools, budget), not only on configurations.
  `
  ALTER TABLE experiments ADD COLUMN kind TEXT NOT NULL DEFAULT 'route'; -- route: configurations; role: a version of the role
  ALTER TABLE experiments ADD COLUMN change TEXT;      -- role: the change the version makes (JSON, a RolePatch)
  ALTER TABLE experiments ADD COLUMN hypothesis TEXT;  -- role: what the change should improve, and why
  ALTER TABLE experiments ADD COLUMN proposed_by TEXT; -- role: who proposed it
  ALTER TABLE improvements ADD COLUMN kind TEXT NOT NULL DEFAULT 'route';
  ALTER TABLE improvements ADD COLUMN change TEXT;     -- role: the change applied (JSON, a RolePatch)
  ALTER TABLE improvements ADD COLUMN undo TEXT;       -- role: the change that puts back what it replaced (JSON, a RolePatch)
  `,
  // 3: task types come from the stage first; a ticket's own work in a repo that nothing else names is 'build', not 'other'.
  `
  UPDATE experiments SET task_type = 'build' WHERE task_type = 'other';
  UPDATE improvements SET task_type = 'build' WHERE task_type = 'other';
  `,
];
