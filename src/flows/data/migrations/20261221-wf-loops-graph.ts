// Every development ticket's loop runs on its development workflow: the switch between it and Radar's code (graph,
// shadow, code) is gone, and so is its column. A ticket whose loop the code ran takes up its workflow where it is.
export default `
  DROP INDEX IF EXISTS wf_loops_mode;
  ALTER TABLE wf_loops DROP COLUMN mode;
`;
