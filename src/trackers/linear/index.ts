// Linear as a repo's tracker, through Linear's GraphQL API with the API key in Radar's vault: the same credential
// `radar connect linear` stores for the Linear service, so connecting Linear once serves both. No agent holds it.

import { parseWhen } from "../../lib/time.ts";
import { readSecret } from "../../secrets/vault.ts";
import { type Issue, type IssueState, type Tracker, type TrackerCtx, TrackerError } from "../tracker.ts";

/** A time Linear gives, in ms; NaN when it can't be read. */
const when = (s: string): number => {
  try {
    return parseWhen(s) ?? Number.NaN;
  } catch {
    return Number.NaN;
  }
};

const KEY = "LINEAR_API_KEY";
const API = "https://api.linear.app/graphql";

type State = { id?: string; name: string; type: string; position?: number };
type Team = { id: string; states: { nodes: { name: string }[] } };
type Node = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  description: string | null;
  state: State;
  team: Team;
  parent: { identifier: string } | null;
  project?: { name: string } | null;
  projectMilestone?: { name: string } | null;
  labels?: { nodes: { name: string }[] };
  children: { nodes: { identifier: string; state: State; team: Team }[] };
  comments: { nodes: { body: string; createdAt: string; user: { name: string } | null }[] };
};
const TEAM = "team { id states { nodes { name } } }";
const ISSUE = `id identifier title url description state { name type } ${TEAM} parent { identifier } project { name } projectMilestone { name } labels { nodes { name } } children { nodes { identifier state { name type } ${TEAM} } } comments(last: 5) { nodes { body createdAt user { name } } }`;

async function gql<T>(c: TrackerCtx, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const key = readSecret(c, KEY, { touch: true }).value;
  if (!key) throw new TrackerError(`${KEY} isn't in Radar's vault: connect Linear with radar connect linear`);
  const r = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: key },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await r.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] };
  if (!r.ok || j.errors?.length || !j.data) throw new TrackerError(`Linear said: ${j.errors?.[0]?.message ?? `HTTP ${r.status}`}`);
  return j.data;
}

const done = (type: string) => type === "completed" || type === "canceled";
/** A state the team named for work that reached its users. Linear has no type for it: teams add one by name. */
const DEPLOYED = /\b(deployed|released|in production|live)\b/i;
const tracksDeploys = (t: Team) => t.states.nodes.some((s) => DEPLOYED.test(s.name));
const stateOf = (s: State): IssueState =>
  s.type === "canceled"
    ? "cancelled"
    : DEPLOYED.test(s.name) && (s.type === "completed" || s.type === "started")
      ? "deployed"
      : s.type === "completed"
        ? "done"
        : s.type === "started"
          ? /review/i.test(s.name)
            ? "review"
            : "started"
          : "open";

const toIssue = (n: Node): Issue => ({
  key: n.identifier,
  title: n.title,
  url: n.url,
  state: stateOf(n.state),
  description: n.description ?? "",
  comments: n.comments.nodes.map((x) => ({ who: x.user?.name ?? "Linear", at: when(x.createdAt), text: x.body })),
  tracksDeploys: tracksDeploys(n.team),
  parent: n.parent?.identifier ?? null,
  children: n.children.nodes.map((x) => ({ key: x.identifier, state: stateOf(x.state), tracksDeploys: tracksDeploys(x.team) })),
  project: n.project?.name ?? null,
  milestone: n.projectMilestone?.name ?? null,
  labels: (n.labels?.nodes ?? []).map((x) => x.name),
});

async function teamIdOf(c: TrackerCtx, key: string): Promise<string> {
  const teams = await gql<{ teams: { nodes: { id: string }[] } }>(
    c,
    "query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }",
    { key },
  );
  const id = teams.teams.nodes[0]?.id;
  if (!id) throw new TrackerError(`Linear has no team with the key ${key}`);
  return id;
}

/** The ids of the labels named that the team may use: every one of `labels` (an error when one is missing), and
 *  those of `optional` that exist. */
async function labelIds(c: TrackerCtx, teamId: string, team: string, labels: string[], optional: string[]): Promise<string[]> {
  const names = [...labels, ...optional];
  if (!names.length) return [];
  const l = await gql<{ issueLabels: { nodes: { id: string; name: string; team: { id: string } | null }[] } }>(
    c,
    "query($names: [String!]) { issueLabels(filter: { name: { in: $names } }) { nodes { id name team { id } } } }",
    { names },
  );
  const usable = l.issueLabels.nodes.filter((x) => !x.team || x.team.id === teamId);
  const missing = labels.filter((n) => !usable.some((x) => x.name === n));
  if (missing.length) throw new TrackerError(`Linear has no label ${missing.join(", ")} for the team ${team}`);
  return names.flatMap((n) => usable.find((x) => x.name === n)?.id ?? []);
}

/** The project's id, and its milestone's, made when the project has none by that name. */
async function projectIds(
  c: TrackerCtx,
  name: string,
  milestone: string | null,
): Promise<{ projectId: string; milestoneId: string | null }> {
  const p = await gql<{ projects: { nodes: { id: string; projectMilestones: { nodes: { id: string; name: string }[] } }[] } }>(
    c,
    "query($name: String!) { projects(filter: { name: { eq: $name } }) { nodes { id projectMilestones { nodes { id name } } } } }",
    { name },
  );
  const project = p.projects.nodes[0];
  if (!project) throw new TrackerError(`Linear has no project named ${name}`);
  if (!milestone) return { projectId: project.id, milestoneId: null };
  const found = project.projectMilestones.nodes.find((x) => x.name === milestone);
  if (found) return { projectId: project.id, milestoneId: found.id };
  const m = await gql<{ projectMilestoneCreate: { success: boolean; projectMilestone: { id: string } | null } }>(
    c,
    "mutation($project: String!, $name: String!) { projectMilestoneCreate(input: { projectId: $project, name: $name }) { success projectMilestone { id } } }",
    { project: project.id, name: milestone },
  );
  const id = m.projectMilestoneCreate.projectMilestone?.id;
  if (!m.projectMilestoneCreate.success || !id) throw new TrackerError(`Linear didn't make the milestone ${milestone} in ${name}`);
  return { projectId: project.id, milestoneId: id };
}

async function idOf(c: TrackerCtx, key: string): Promise<string> {
  const d = await gql<{ issue: { id: string } | null }>(c, "query($id: String!) { issue(id: $id) { id } }", { id: key });
  if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
  return d.issue.id;
}

const KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d+$/;

export const linear: Tracker = {
  name: "linear",
  label: "Linear",
  team: "a team's key (ENG)",
  parse(ref) {
    const s = ref.trim();
    if (KEY_RE.test(s)) return s.toUpperCase();
    const m = /^https?:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d+)(?:[/?#]|$)/.exec(s);
    return m ? (m[1] as string).toUpperCase() : null;
  },
  async lookup(c, key) {
    const d = await gql<{ issue: Node | null }>(c, `query($id: String!) { issue(id: $id) { ${ISSUE} } }`, { id: key });
    if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
    return toIssue(d.issue);
  },
  async create(c, place, o) {
    const teamId = await teamIdOf(c, place.team);
    const input: Record<string, unknown> = { teamId, title: o.title, description: o.description };
    const labels = await labelIds(c, teamId, place.team, place.labels, place.optional);
    if (labels.length) input.labelIds = labels;
    if (place.project) {
      const ids = await projectIds(c, place.project, place.milestone);
      input.projectId = ids.projectId;
      if (ids.milestoneId) input.projectMilestoneId = ids.milestoneId;
    } else if (place.milestone) throw new TrackerError("a milestone belongs to a project: name the project too");
    const d = await gql<{ issueCreate: { success: boolean; issue: Node | null } }>(
      c,
      `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE} } } }`,
      { input },
    );
    if (!d.issueCreate.success || !d.issueCreate.issue) throw new TrackerError("Linear didn't create the issue");
    return toIssue(d.issueCreate.issue);
  },
  async relate(c, a, kind, b) {
    const [ida, idb] = [await idOf(c, a), await idOf(c, b)];
    if (kind === "blocks" || kind === "related")
      await gql(
        c,
        `mutation($a: String!, $b: String!) { issueRelationCreate(input: { issueId: $a, relatedIssueId: $b, type: ${kind} }) { success } }`,
        { a: ida, b: idb },
      );
    else
      await gql(c, "mutation($a: String!, $b: String!) { issueUpdate(id: $b, input: { parentId: $a }) { success } }", { a: ida, b: idb });
  },
  async unblock(c, a, b) {
    const [ida, idb] = [await idOf(c, a), await idOf(c, b)];
    const d = await gql<{ issue: { relations: { nodes: { id: string; type: string; relatedIssue: { id: string } }[] } } | null }>(
      c,
      "query($a: String!) { issue(id: $a) { relations(first: 100) { nodes { id type relatedIssue { id } } } } }",
      { a: ida },
    );
    for (const r of d.issue?.relations.nodes ?? [])
      if (r.type === "blocks" && r.relatedIssue.id === idb)
        await gql(c, "mutation($id: String!) { issueRelationDelete(id: $id) { success } }", { id: r.id });
  },
  async createProject(c, o) {
    const teamId = await teamIdOf(c, o.team);
    const d = await gql<{ projectCreate: { success: boolean; project: { name: string; url: string } | null } }>(
      c,
      "mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { success project { name url } } }",
      { input: { name: o.name, teamIds: [teamId], ...(o.about ? { description: o.about } : {}) } },
    );
    if (!d.projectCreate.success || !d.projectCreate.project) throw new TrackerError(`Linear didn't make the project ${o.name}`);
    return d.projectCreate.project;
  },
  async place(c, key, p) {
    const d = await gql<{ issue: { id: string; team: { id: string; key: string } } | null }>(
      c,
      "query($id: String!) { issue(id: $id) { id team { id key } } }",
      { id: key },
    );
    if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
    const input: Record<string, unknown> = {};
    const labels = await labelIds(c, d.issue.team.id, d.issue.team.key, p.labels, p.optional);
    if (labels.length) input.addedLabelIds = labels;
    if (p.project) {
      const ids = await projectIds(c, p.project, p.milestone);
      input.projectId = ids.projectId;
      input.projectMilestoneId = ids.milestoneId;
    } else if (p.milestone) {
      const cur = await gql<{ issue: { project: { name: string } | null } | null }>(
        c,
        "query($id: String!) { issue(id: $id) { project { name } } }",
        {
          id: key,
        },
      );
      const project = cur.issue?.project?.name;
      if (!project) throw new TrackerError(`${key} is in no project, so it can't take the milestone ${p.milestone}`);
      input.projectMilestoneId = (await projectIds(c, project, p.milestone)).milestoneId;
    }
    const u = await gql<{ issueUpdate: { success: boolean; issue: Node | null } }>(
      c,
      `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE} } } }`,
      { id: d.issue.id, input },
    );
    if (!u.issueUpdate.success || !u.issueUpdate.issue) throw new TrackerError(`Linear didn't move ${key}`);
    return toIssue(u.issueUpdate.issue);
  },
  async update(c, key, o) {
    const d = await gql<{ issueUpdate: { success: boolean; issue: Node | null } }>(
      c,
      `mutation($id: String!, $description: String!) { issueUpdate(id: $id, input: { description: $description }) { success issue { ${ISSUE} } } }`,
      { id: await idOf(c, key), description: o.description },
    );
    if (!d.issueUpdate.success || !d.issueUpdate.issue) throw new TrackerError(`Linear didn't update ${key}`);
    return toIssue(d.issueUpdate.issue);
  },
  async comment(c, key, text) {
    await gql(c, "mutation($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }", {
      id: await idOf(c, key),
      body: text,
    });
  },
  async duplicate(c, key, of) {
    const d = await gql<{ issue: { id: string; state: State; team: { states: { nodes: Required<State>[] } } } | null }>(
      c,
      "query($id: String!) { issue(id: $id) { id state { name type } team { states { nodes { id name type position } } } } }",
      { id: key },
    );
    if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
    await gql(
      c,
      "mutation($a: String!, $b: String!) { issueRelationCreate(input: { issueId: $a, relatedIssueId: $b, type: duplicate }) { success } }",
      { a: d.issue.id, b: await idOf(c, of) },
    );
    if (done(d.issue.state.type)) return;
    const cancelled = d.issue.team.states.nodes.filter((s) => s.type === "canceled").sort((x, y) => x.position - y.position);
    const target = cancelled.find((s) => /duplicate/i.test(s.name)) ?? cancelled[0];
    if (target)
      await gql(c, "mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }", {
        id: d.issue.id,
        state: target.id,
      });
  },
  // Linear's own Markdown for a collapsible section.
  collapsed: (title, body) => `>>> ${title}\n\n${body}\n\n>>>`,
  async move(c, key, to) {
    const d = await gql<{ issue: { id: string; state: State; team: { states: { nodes: Required<State>[] } } } | null }>(
      c,
      "query($id: String!) { issue(id: $id) { id state { name type } team { states { nodes { id name type position } } } } }",
      { id: key },
    );
    if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
    const { state, team } = d.issue;
    if (done(state.type) || DEPLOYED.test(state.name)) return;
    const states = [...team.states.nodes].sort((x, y) => x.position - y.position);
    // Done is the team's first completed state that isn't a deployed one: Radar never says work reached its users.
    const target =
      to === "done"
        ? states.find((s) => s.type === "completed" && !DEPLOYED.test(s.name))
        : /review/i.test(state.name)
          ? null
          : (states.find((s) => s.type === "started" && /review/i.test(s.name)) ??
            (state.type === "started" ? null : states.find((s) => s.type === "started")));
    if (!target) return;
    await gql(c, "mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }", {
      id: d.issue.id,
      state: target.id,
    });
  },
};
