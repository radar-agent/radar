// Who runs the development loop for a workflow's streams and repos (docs/plans/workflow-language.md, "The development
// loop as a workflow"): the loop's switch (code, shadow or graph) and the development workflow its tickets run.
export default `
  ALTER TABLE workflows ADD COLUMN loop TEXT NOT NULL DEFAULT '{}'; -- JSON: {mode?: code|shadow|graph, development?: <flow name>}
`;
