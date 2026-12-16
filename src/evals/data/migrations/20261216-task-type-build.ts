// Task types come from the stage first; a ticket's own work in a repo that nothing else names is 'build', not 'other'.
export default `
  UPDATE experiments SET task_type = 'build' WHERE task_type = 'other';
  UPDATE improvements SET task_type = 'build' WHERE task_type = 'other';
`;
