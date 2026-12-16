// The fit module's reduce and split (docs/plans/matching.md, step 4): every ticket in a tree of work no configuration
// cleared, the root first filed, the chunks a split made and the helpers fit filed (research, plans, splits, checks).
export default `
  CREATE TABLE fit_tree (
    ticket      TEXT PRIMARY KEY,
    root        TEXT NOT NULL,             -- the ticket the tree started from
    parent      TEXT,                      -- the ticket it serves; NULL for a root
    depth       INTEGER NOT NULL,          -- levels of split above it: 0 for a root
    part        TEXT NOT NULL,             -- root | chunk | research | plan | split | check
    files       TEXT NOT NULL DEFAULT '[]', -- JSON: a chunk's files
    state       TEXT,                      -- a root's or chunk's: reducing | splitting | split | checking | asked | run | done; a helper's: read once fit read it
    axis        TEXT,                      -- why nothing cleared it when fit last acted: difficulty | size | both
    before      TEXT,                      -- JSON {difficulty, size}: its profile when fit last acted
    reduces     INTEGER NOT NULL DEFAULT 0, -- research and plan rounds filed for it
    ask         TEXT,                      -- the question a stop rule filed
    found       INTEGER NOT NULL DEFAULT 0, -- a chunk's: 1 once what it found was passed up
    at          INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX fit_tree_root ON fit_tree (root);
  CREATE INDEX fit_tree_parent ON fit_tree (parent);
`;
