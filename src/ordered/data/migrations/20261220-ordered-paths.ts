// The ordered module's setting: the folders in each repo whose entries must sort in the order they land (migrations).
export default `
  CREATE TABLE ordered_paths (
    repo        TEXT PRIMARY KEY,        -- repos.name
    paths       TEXT NOT NULL,           -- JSON [string]: folders from the repo's root, such as db/migrations
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
`;
