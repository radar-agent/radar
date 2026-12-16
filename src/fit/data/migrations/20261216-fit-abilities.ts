// The fit module's learning (docs/plans/matching.md, step 2): public sources' priors and model facts as last fetched,
// when each source was read, and every fit of abilities with what it found for each configuration and kind.
export default `
  CREATE TABLE fit_sources (
    id          TEXT PRIMARY KEY,          -- a source's id (ABILITY_PRIORS or MODEL_FACTS)
    what        TEXT NOT NULL,             -- priors | facts
    tried_at    INTEGER NOT NULL,          -- the last time it was read
    fetched_at  INTEGER,                   -- the last time a read worked; NULL: never
    rows        INTEGER NOT NULL DEFAULT 0, -- what that read gave
    error       TEXT                       -- why the last read failed; NULL: it worked
  );
  CREATE TABLE fit_priors (
    source      TEXT NOT NULL,
    benchmark   TEXT NOT NULL,
    model       TEXT NOT NULL,             -- canonical id (canonicalModel)
    kind        TEXT NOT NULL,             -- a kind of work, or '*' for every kind
    axis        TEXT NOT NULL,             -- ability | horizon
    score       REAL NOT NULL,             -- the benchmark's own number
    mean        REAL NOT NULL,             -- on Radar's 1-100 scale
    weight      REAL NOT NULL,             -- what it's worth in runs, before discounts
    flags       TEXT NOT NULL DEFAULT '[]', -- JSON: vendor, scaffold, saturated
    measured_at INTEGER NOT NULL,
    fetched_at  INTEGER NOT NULL,
    PRIMARY KEY (source, benchmark, model, kind, axis)
  );
  CREATE INDEX fit_priors_model ON fit_priors (model);
  CREATE TABLE fit_facts (
    model       TEXT NOT NULL,             -- canonical id
    source      TEXT NOT NULL,
    facts       TEXT NOT NULL,             -- JSON ModelFacts: context, modalities, tools, price, family, release date
    fetched_at  INTEGER NOT NULL,
    PRIMARY KEY (model, source)
  );
  CREATE TABLE fit_fits (
    id          INTEGER PRIMARY KEY,
    at          INTEGER NOT NULL,
    label       TEXT NOT NULL,             -- the outcome label it learned from: 'outcome-1'
    outcomes    INTEGER NOT NULL,
    shift       REAL,                      -- the calibration added to every prior; NULL: too few runs to calibrate
    ms          INTEGER NOT NULL
  );
  CREATE TABLE fit_abilities (
    fit         INTEGER NOT NULL,
    route       TEXT NOT NULL,             -- the configuration: harness/connection/model[@effort]
    kind        TEXT NOT NULL,
    ability     REAL NOT NULL,             -- where it does work of this difficulty half the time
    sd          REAL NOT NULL,
    horizon     REAL NOT NULL,             -- the size it does 80% of the time
    horizon_sd  REAL NOT NULL,
    runs        INTEGER NOT NULL,          -- outcomes of this configuration at this kind
    model_runs  INTEGER NOT NULL,          -- outcomes of its model at this kind, on any configuration
    model       TEXT NOT NULL,             -- the canonical id it was joined to priors by
    prior       TEXT,                      -- JSON {mean, weight, sources}; NULL: no source named its model
    PRIMARY KEY (fit, route, kind)
  );
`;
