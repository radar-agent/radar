// Linear as a repo's tracker, through Linear's GraphQL API with the API key in Radar's vault: the same credential
// `radar connect linear` stores for the Linear service, so connecting Linear once serves both. No agent holds it.

import { readSecret } from "../../secrets/vault.ts";
import { type Issue, type IssueState, type Tracker, type TrackerCtx, TrackerError } from "../tracker.ts";

const KEY = "LINEAR_API_KEY";
const API = "https://api.linear.app/graphql";

type State = { id?: string; name: string; type: string; position?: number };
type Node = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  state: State;
  parent: { identifier: string } | null;
  children: { nodes: { identifier: string; state: { type: string } }[] };
};
const ISSUE = "id identifier title url state { name type } parent { identifier } children { nodes { identifier state { type } } }";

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
const stateOf = (s: State): IssueState =>
  s.type === "completed"
    ? "done"
    : s.type === "canceled"
      ? "cancelled"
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
  parent: n.parent?.identifier ?? null,
  children: n.children.nodes.map((x) => ({ key: x.identifier, finished: done(x.state.type) })),
});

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
    const teams = await gql<{ teams: { nodes: { id: string }[] } }>(
      c,
      "query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }",
      { key: place.team },
    );
    const teamId = teams.teams.nodes[0]?.id;
    if (!teamId) throw new TrackerError(`Linear has no team with the key ${place.team}`);
    const input: Record<string, unknown> = { teamId, title: o.title, description: o.description };
    if (place.project) {
      const p = await gql<{ projects: { nodes: { id: string; projectMilestones: { nodes: { id: string; name: string }[] } }[] } }>(
        c,
        "query($name: String!) { projects(filter: { name: { eq: $name } }) { nodes { id projectMilestones { nodes { id name } } } } }",
        { name: place.project },
      );
      const project = p.projects.nodes[0];
      if (!project) throw new TrackerError(`Linear has no project named ${place.project}`);
      input.projectId = project.id;
      if (place.milestone) {
        const m = project.projectMilestones.nodes.find((x) => x.name === place.milestone);
        if (!m) throw new TrackerError(`${place.project} has no milestone named ${place.milestone}`);
        input.projectMilestoneId = m.id;
      }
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
    if (kind === "blocks")
      await gql(
        c,
        "mutation($a: String!, $b: String!) { issueRelationCreate(input: { issueId: $a, relatedIssueId: $b, type: blocks }) { success } }",
        { a: ida, b: idb },
      );
    else
      await gql(c, "mutation($a: String!, $b: String!) { issueUpdate(id: $b, input: { parentId: $a }) { success } }", { a: ida, b: idb });
  },
  async move(c, key, to) {
    const d = await gql<{ issue: { id: string; state: State; team: { states: { nodes: Required<State>[] } } } | null }>(
      c,
      "query($id: String!) { issue(id: $id) { id state { name type } team { states { nodes { id name type position } } } } }",
      { id: key },
    );
    if (!d.issue) throw new TrackerError(`Linear has no issue ${key}`);
    const { state, team } = d.issue;
    if (done(state.type)) return;
    const states = [...team.states.nodes].sort((x, y) => x.position - y.position);
    const target =
      to === "done"
        ? states.find((s) => s.type === "completed")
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
