// The workflows module's own tables (MODULE_SCHEMA, src/data/schema.ts): each workflow as it is now, and every version
// it has been, so any change can be read back and put back. Each migration runs once, in order. The list is frozen: a
// new migration is a file of its own in data/migrations/ (src/data/migrations/README.md).

export const WORKFLOWS_MIGRATIONS: string[] = [
  // 1: workflows and their versions.
  `
  CREATE TABLE workflows (
    name        TEXT PRIMARY KEY,        -- lowercase words and dashes: billing, default
    version     INTEGER NOT NULL,        -- 1, then one more on every change
    title       TEXT NOT NULL,
    about       TEXT NOT NULL DEFAULT '', -- what it's for, in the words of whoever wrote it
    streams     TEXT NOT NULL DEFAULT '[]', -- JSON: the streams it's for ('general' for General); [] any
    repos       TEXT NOT NULL DEFAULT '[]', -- JSON: the repos it's for; [] any
    stages      TEXT NOT NULL DEFAULT '{}', -- JSON: {stage: [{role, when?}]}, the first rule that matches decides
    locked      INTEGER NOT NULL DEFAULT 0, -- 1: only the person changes it
    off         INTEGER NOT NULL DEFAULT 0, -- 1: it binds nothing (kept, to switch back on)
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_by  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE TABLE workflow_versions (
    name        TEXT NOT NULL,
    version     INTEGER NOT NULL,
    body        TEXT NOT NULL,           -- JSON: the workflow as it was at this version (Workflow without its record fields)
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL,
    why         TEXT NOT NULL,           -- why it changed, as whoever changed it said
    PRIMARY KEY (name, version)
  );
  `,
];
