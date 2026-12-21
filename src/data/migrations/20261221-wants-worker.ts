// A ticket a run holds stays in_progress between its workers: `wants_worker` is its run asking the conductor for the
// next one (a round), cleared when one claims it.
export default `
  ALTER TABLE tickets ADD COLUMN wants_worker INTEGER NOT NULL DEFAULT 0;
`;
