// A stream's default base (the branch a ticket filed into it without one starts from; null: the repo's), and
// on_demand (1: it runs work as it arrives and is never reported starved or planned).
export default `
  ALTER TABLE streams ADD COLUMN default_base TEXT;
  ALTER TABLE streams ADD COLUMN on_demand INTEGER NOT NULL DEFAULT 0;
`;
