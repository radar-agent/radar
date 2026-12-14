// The plugins module's own tables (MODULE_SCHEMA, src/data/schema.ts): where each plugin came from and what it's pinned
// to, and the plugins' settings that aren't secrets (those are in the vault). Each migration runs once, in order.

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
];
