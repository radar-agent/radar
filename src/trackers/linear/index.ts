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
  children: { nodes: { identifier: string; state: State; team: Team }[] };
  comments: { nodes: { body: string; createdAt: string; user: { name: string } | null }[] };
};
const TEAM = "team { id states { nodes { name } } }";
const ISSUE = `id identifier title url description state { name type } ${TEAM} parent { identifier } children { nodes { identifier state { name type } ${TEAM} } } comments(last: 5) { nodes { body createdAt user { name } } }`;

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
    if (place.labels.length) {
      const l = await gql<{ issueLabels: { nodes: { id: string; name: string; team: { id: string } | null }[] } }>(
        c,
        "query($names: [String!]) { issueLabels(filter: { name: { in: $names } }) { nodes { id name team { id } } } }",
        { names: place.labels },
      );
      const usable = l.issueLabels.nodes.filter((x) => !x.team || x.team.id === teamId);
      const missing = place.labels.filter((n) => !usable.some((x) => x.name === n));
      if (missing.length) throw new TrackerError(`Linear has no label ${missing.join(", ")} for the team ${place.team}`);
      input.labelIds = place.labels.map((n) => usable.find((x) => x.name === n)?.id);
    }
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
