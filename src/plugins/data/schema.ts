// The plugins module's own tables (MODULE_SCHEMA, src/data/schema.ts): where each plugin came from and what it's pinned
// to, and the plugins' settings that aren't secrets (those are in the vault). Each migration runs once, in order. The
// list is frozen: a new migration is a file of its own in data/migrations/ (src/data/migrations/README.md).

export const PLUGINS_MIGRATIONS: string[] = [
  // 1: installed plugins' sources, and their settings.
  `
  CREATE TABLE plugin_sources (
    name         TEXT PRIMARY KEY,          -- the plugin's name: its folder in ~/.radar/plugins/
    kind         TEXT NOT NULL,             -- folder | git
    source       TEXT NOT NULL,             -- the folder or the git URL its files come from
    ref          TEXT,                      -- a git source's branch, tag or commit, as given; null: its default branch
    subdir       TEXT,                      -- the plugin's folder inside the source, or null for its root
    via          TEXT,                      -- the marketplace it was chosen from (as given to add), or null
    sha          TEXT,                      -- the commit a git source is pinned to
    version      TEXT,                      -- the manifest's version when it was added or last updated
    added_by     TEXT NOT NULL,
    added_at     INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE TABLE plugin_settings (
    plugin       TEXT NOT NULL,
    key          TEXT NOT NULL,             -- a userConfig key of the plugin's manifest
    value        TEXT NOT NULL,
    set_by       TEXT NOT NULL,
    set_at       INTEGER NOT NULL,
    PRIMARY KEY (plugin, key)
  );
  `,
  // 2: plugins' recurring jobs: when each was first seen and last filed.
  `
  CREATE TABLE plugin_jobs (
    plugin       TEXT NOT NULL,
    job          TEXT NOT NULL,             -- the job's name in metadata.radar.jobs
    first_seen   INTEGER NOT NULL,          -- when Radar first read it: a schedule counts from here until it first runs
    last_due     INTEGER,                   -- the last time it fell due (filed, or skipped while the last was open)
    last_ticket  TEXT,                      -- the ticket it last filed
    PRIMARY KEY (plugin, job)
  );
  `,
  // 3: runs of plugins' commands Radar starts in the background: a job's, or a page's refresh.
  `
  CREATE TABLE plugin_runs (
    id           TEXT PRIMARY KEY,
    plugin       TEXT NOT NULL,
    job          TEXT,                      -- the job it ran for, or null (a page's refresh, one run by hand)
    command      TEXT NOT NULL,             -- what ran, as JSON: the words after radar plugin run <plugin>
    started_by   TEXT NOT NULL,
    started_at   INTEGER NOT NULL,
    pid          INTEGER,                   -- the process recording it, while it runs
    ended_at     INTEGER,
    exit_code    INTEGER,                   -- null while it runs, or when it ended without saying (lost)
    log          TEXT NOT NULL              -- its output, in the plugin's data folder
  );
  CREATE INDEX plugin_runs_by_plugin ON plugin_runs (plugin, started_at);
  `,
  // 4: the access the person approved for each plugin: what its commands may use of each connected service.
  `
  CREATE TABLE plugin_grants (
    plugin       TEXT PRIMARY KEY,
    scopes       TEXT NOT NULL,             -- JSON: service id -> read | write, as the plugin asked when approved
    granted_by   TEXT NOT NULL,
    granted_at   INTEGER NOT NULL
  );
  `,
];
