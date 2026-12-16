// Which reader is reading a source now (src/ingest/claims.ts), so two never read the same one.
export default `
  CREATE TABLE IF NOT EXISTS ingest_claims (
    source      TEXT PRIMARY KEY,        -- sources.id
    holder      TEXT NOT NULL,           -- the reading pass: one id per pass
    pid         INTEGER NOT NULL,        -- its process: a claim whose process is gone is free
    at          INTEGER NOT NULL,
    until       INTEGER NOT NULL         -- a claim past this is free, whatever its process
  );
`;
