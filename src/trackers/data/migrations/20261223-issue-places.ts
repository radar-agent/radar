// Where each issue sits in its tracker (docs/plans/customer-requests.md, step 2). `ticket_places` is a ticket's own
// project, milestone, team and labels, over what its parent, stream, source and repo say. `ticket_links.placed` is the
// project and milestone of an issue Radar filed as the tracker read them back after Radar last set them, so a person's
// move since is seen and kept. `tracker_repos.type_labels` names the label each kind of ticket gets (bug → Bug).
export default `
  CREATE TABLE ticket_places (
    ticket      TEXT PRIMARY KEY,        -- tickets.id
    team        TEXT,                    -- the team its issue is filed in, over its repo's
    project     TEXT,
    milestone   TEXT,                    -- a milestone of its project (made when it doesn't exist yet)
    labels      TEXT NOT NULL DEFAULT '[]',
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
  );
  ALTER TABLE ticket_links ADD COLUMN placed TEXT;
  ALTER TABLE tracker_repos ADD COLUMN type_labels TEXT NOT NULL DEFAULT '{}';
`;
