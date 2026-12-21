// Who runs each ticket's development loop (docs/plans/workflow-language.md, "The development loop as a workflow"): the
// mode the person's switch gave it when it was first claimed, the development workflow chosen for it, its current run,
// and the process settling its hand-back now (one process moves a ticket's run at a time).
export default `
  CREATE TABLE wf_loops (
    ticket      TEXT PRIMARY KEY,         -- tickets.id
    mode        TEXT NOT NULL,            -- code | shadow | graph
    workflow    TEXT NOT NULL,            -- the development workflow it runs, or is compared with
    run         TEXT,                     -- wf_runs.id: its current (or last) development run
    held_pid    INTEGER,                  -- the process moving its run inside a hand-back, while it does
    why         TEXT,                     -- why it runs as it does, when that isn't the switch's choice
    at          INTEGER NOT NULL          -- when it was decided
  );
  CREATE INDEX wf_loops_mode ON wf_loops(mode);
`;
