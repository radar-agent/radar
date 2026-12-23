// The API `radar ui` serves (src/ui/server.ts), typed. Same modules as the CLI behind it.
import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

export class ApiError extends Error {}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(path, {
    method: init?.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (r.status === 401) {
    window.dispatchEvent(new Event("radar:locked-out"));
    throw new ApiError("This page lost its access to Radar: open the link `radar ui` printed");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError((data as { error?: string }).error ?? `${r.status} ${r.statusText}`);
  return data as T;
}

export const R = (res: string, id?: string | number) => `/api/r/${res}${id !== undefined ? `/${encodeURIComponent(String(id))}` : ""}`;
export const qs = (params: Record<string, string | number | undefined | null>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
};

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: 1 } },
});

/** GET with caching; `path` is the cache key. */
export const useApi = <T>(path: string | null) =>
  useQuery<T>({ queryKey: [path], queryFn: () => api<T>(path as string), enabled: path !== null });

/** A change: runs, toasts the message (or the error), and refetches everything on screen. */
export function useAction<V = void, T = unknown>(fn: (v: V) => Promise<T>, ok?: string | ((r: T, v: V) => string | null)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      const m =
        typeof ok === "function"
          ? ok(r, v)
          : (ok ?? (r && typeof r === "object" && "message" in r ? String((r as { message: unknown }).message) : null));
      if (m) toast.success(m);
      qc.invalidateQueries();
    },
    onError: (e) => toast.error(e.message),
  });
}

/** Loads the theme again (/theme.css: the style's tokens as the CSS variables Tailwind's utilities read), so a new
 *  style shows at once. The new sheet goes in beside the old one, and the old goes once it has loaded: no flash. */
export function reloadStyle(): void {
  const old = document.getElementById("radar-style") as HTMLLinkElement | null;
  const next = document.createElement("link");
  next.rel = "stylesheet";
  next.href = `/theme.css?at=${Date.now()}`;
  next.onload = () => {
    old?.remove();
    next.id = "radar-style";
  };
  (old ?? document.head.lastElementChild)?.after(next);
}

// ------------------------------------------------------------------------------------------------- shapes
export type Kind = "ask" | "review" | "parked" | "outbox" | "rule" | "flag" | "machine";
export type Option = { choice: string; cost?: string; risk?: string };
export type InboxItem = {
  kind: Kind;
  id: string;
  title: string;
  detail: string;
  since: number;
  options?: Option[];
  recommend?: number | null;
  why?: string;
  refs?: string[];
  ticket?: string | null;
  by?: string;
  replyPrompt: string;
  /** A message waiting for the person's OK: what goes out, for them to change before it does. */
  edit?: { prompt: string; text: string };
  actions: { key: string; label: string; confirm: string | null }[];
  facts?: string[];
  links?: { label: string; url: string }[];
  notes?: string;
  detailHtml?: string;
};
export type Card = {
  id: string;
  title: string;
  repo: string | null;
  priority: number;
  status: string;
  role: string | null;
  labels: string[];
  attempts: number;
  blockedBy: string[];
  deferred: number | null;
  error: string | null;
  updated: number;
};
export type Board = Record<"running" | "review" | "ready" | "waiting" | "backlog" | "done", Card[]>;
export type Field = {
  type: string;
  access: "rw" | "create" | "ro";
  doc?: string;
  values?: string[];
  nullable?: boolean;
  required?: boolean;
};
export type Schema = {
  name: string;
  plural: string;
  doc: string;
  id: string;
  columns: string[];
  filters?: string[];
  operations: Record<string, true | string>;
  fields: Record<string, Field>;
};
export type Ticket = {
  id: string;
  title: string;
  type: string;
  status: string;
  priority: number;
  repo: string | null;
  branch: string | null;
  role: string | null;
  labels: string[];
  acceptance: { text: string; done: boolean }[];
  brief: string;
  handoff: string | null;
  context: string | null;
  attempts: number;
  last_error: string | null;
  claimed_by: string | null;
  lease_expires_at: number | null;
  created_at: number;
  created_by: string;
  updated_at: number;
  /** What modules know about it (its tracker issue). */
  facts?: { label: string; text: string; url?: string | null }[];
  _html?: { story?: string | null; brief?: string | null; handoff?: string | null; context?: string | null };
  /** Its story's notes (evidence that backs the story without changing it), oldest first. */
  _notes?: { by: string; at: number; kind: string; text: string; html: string }[];
};
export type Event = { seq: number; at: number; actor: string; kind: string; ticket: string | null; payload: unknown };
export type Relation = { src: string; dst: string; kind: string };
export type Note = {
  id: string;
  kind: string;
  title: string;
  status: string;
  body: string;
  links: string[];
  updated_at: number;
  _html?: { body?: string | null };
};
export type Belief = {
  id: string;
  note: string;
  claim: string;
  basis: string;
  evidence: string[];
  valid_from: number;
  valid_until: number | null;
  recorded_at: number;
  superseded_by: string | null;
};
export type Rule = {
  id: string;
  statement: string;
  scope: string;
  domain: string;
  strength: string;
  source: string;
  status: string;
  evidence: unknown[];
  applied_count: number;
};
export type Voice = { name: string; description: string | null; examples: number; card: { traits?: string[] } };
export type Slot = {
  idx: number;
  state: string;
  ticket: string | null;
  broken_why: string | null;
  last_used_at: number | null;
  stream?: string | null;
};
export type Repo = {
  name: string;
  path: string;
  pool_size: number;
  base: string;
  push_remote: string | null;
  push_on: string;
  install: string[] | null;
  land?: string;
  trunk_push?: "ask" | "fast-forward-after-land" | "rewrite-with-lease";
};
export type Pool = { repo: Repo; health: { prunable: unknown[]; foreign: unknown[] }; slots: Slot[] }[];
export type Hit = { ref: string; kind: string; title: string; snippet: string };
export type LogEntry = { ts: string; level: string; proc: string; event: string; msg: string; task?: string };
export type Usage = {
  harness: string;
  role: string;
  runs: number;
  input: number;
  output: number;
  cache_read: number;
  usd: number;
  avg_context: number;
};
// The work graph and workstream pages (src/ui/work.ts).
export type Tone = "queued" | "working" | "waiting" | "done" | "failed" | "cancelled";
export type GraphNode = {
  id: string;
  title: string;
  type: string;
  status: string;
  tone: Tone;
  ready: boolean;
  priority: number;
  repo: string | null;
  role: string;
  stream: string | null;
  epic: string | null;
  attempts: number;
  error: string | null;
  updated: number;
  asks: number;
  worker: { started: number; route: string | null; machine: string | null } | null;
  pr: { key: string; url: string; state: string; rounds: number } | null;
};
export type GraphEdge = { src: string; dst: string; kind: "blocks" | "parent_of" };
export type Graph = { scope: string; nodes: GraphNode[]; edges: GraphEdge[]; hiddenDone: number };
export type StreamSummary = {
  held: HeldView | null;
  name: string;
  title: string;
  reserve: number;
  cap: number | null;
  lend: boolean;
  priority: number;
  open: number;
  running: number;
  ready: number;
};
export type StreamCounts = {
  tickets: number;
  open: number;
  running: number;
  ready: number;
  waiting: number;
  done: number;
  failed: number;
  cancelled: number;
  messages: number;
};
export type StreamPage = {
  stream: {
    name: string;
    title: string;
    reserve: number;
    cap: number | null;
    lend: boolean;
    priority: number;
    land: string | null;
    checkouts: Record<string, number>;
    match: Record<string, string[]>;
  } | null;
  general: boolean;
  counts: StreamCounts;
  held: { repo: string; reserved: number; leased: number }[];
  warnings: string[];
  graph: Graph;
  roles: {
    role: string;
    routes: string[];
    done: number;
    failed: number;
    total: number;
    tickets: { id: string; tone: Tone; title: string; by: "radar" | "you" | "agent" }[];
  }[];
  agents: {
    ticket: string;
    title: string;
    role: string;
    route: string | null;
    machine: string | null;
    started: number;
    requests: number;
    tokens: number;
    context: number;
  }[];
  timeline: { at: number; ticket: string; sender: string; text: string; kind: string }[];
  usage: {
    key: string;
    runs: number;
    requests: number;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    tokens: number;
    maxContext: number;
    avgContext: number;
    modelMs: number;
    toolMs: number;
    tools: number;
  }[];
  drive: StreamDrive;
};
/** A stream's hold (src/ui/work.ts heldView): until null is until resumed; all: everything stops, rounds on open PRs
 *  included (else new work only); by: who held it. */
export type HeldView = { why: string; since: number; until: number | null; all: boolean; by: string | null };
/** Where a stream is going and how far Radar drives it (src/ui/work.ts streamDrive). */
export type StreamDrive = {
  goal: string;
  milestone: string;
  done_when: string;
  autonomy: { level: number; name: string; ceiling: number; pinned: boolean };
  held: HeldView | null;
  starved: boolean;
  news: { kind: string; at: number; to: string; text: string } | null;
};
export type Meta = { style: string; profile: string; home: string; actor: string };

export type Commitment = {
  id: string;
  text: string;
  owner: string;
  mine: boolean;
  due_at: number | null;
  status: "open" | "done" | "dropped";
  source: string | null;
  quote: string;
  ticket: string | null;
  created_at: number;
};
export type Meeting = {
  id: string;
  title: string;
  created_at: number;
  extracted_at: number | null;
  extract_error: string | null;
  meta: {
    date?: string;
    summary?: string;
    attendees?: string[];
    extracted?: { commitments: number; mine: number; decisions: number; learned: number; questions: number };
  };
};

/** Sends files to Radar's drop folder; the conductor reads them. Returns one message per file. */
export async function uploadFiles(files: File[]): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(f);
    });
    out.push((await api<{ message: string }>("/api/ingest", { method: "POST", body: { name: f.name, data } })).message);
  }
  return out;
}

export type Schedule = { days: number[]; from: number; to: number; everyMins: number };
export type ServiceView = {
  id: string;
  name: string;
  doc: string;
  connect: string;
  connected: boolean;
  status: "connected" | "error" | "not_connected";
  account: string | null;
  lastOkAt: number | null;
  lastError: string | null;
  lastPolledAt: number | null;
  schedule: Schedule;
  foundThisWeek: number;
  sources: { id: string; doc: string }[];
  options: { key: string; label: string; doc: string; choices: { value: string; label: string }[]; value: string }[];
};

export type LoopMetrics = {
  role: string;
  tickets: number;
  costUsd: number;
  costPerTicket: number;
  reviews: number;
  blockedRounds: number;
  findings: number;
  repeatRate: number | null;
  resolutionRate: number | null;
  verifierRejectRate: number | null;
  stepBacks: number;
  proposals: number;
  proposalsRejected: number;
  alreadyDone: number;
  restarts: number;
};

// ------------------------------------------------------------------------------------------------- models
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type Offer = {
  route: string;
  harness: string;
  connectionKey: string;
  connection: string;
  provider: string | null;
  model: string;
  context: number | null;
  maxOut: number | null;
  thinking: boolean | null;
  images: boolean | null;
  efforts: Effort[];
  cost: { input: number; output: number } | null;
  custom: boolean;
};
/** Whether a provider may train on what it's sent (src/harness/data-use.ts). */
export type DataUse = { trains: "no" | "setting" | "may" | "unknown"; why: string; check?: string };
export type Scorecard = { runs: number; usd: number; avgUsd: number; avgSec: number; reviewed: number; passedFirst: number };
export type ModelNode = {
  route: string;
  model: string;
  enabled: boolean;
  explicit: boolean | null;
  added: boolean;
  efforts: { level: Effort; enabled: boolean }[];
  cost: Offer["cost"];
  context: number | null;
  custom: boolean;
  notes: string;
  tags: string[];
  stats: Scorecard | null;
  data: DataUse;
  /** Its own usage limit's hold on this connection (the connection's other models still run). */
  held: { until: number; why: string; kind: string } | null;
};
export type Budget = { window: "day" | "week" | "month"; usd: number; action: "warn" | "hold" };
export type BudgetState = Budget & { spent: number; over: boolean; resets: number };
export type ConnectionNode = {
  key: string;
  harness: string;
  id: string;
  name: string;
  auth: "subscription" | "api-key" | "oauth" | "server" | "default";
  ready: boolean;
  why: string | null;
  custom: boolean;
  baseUrl?: string;
  env?: string;
  listed: number;
  enabled: boolean;
  mode: "all" | "pick";
  budgets: BudgetState[];
  notes: string;
  held: { until: number; why: string; kind: string } | null;
  spentToday: number;
  spentMonth: number;
  models: ModelNode[];
  data: DataUse;
  checked: boolean;
  /** The worker machines it's on when only they have it (a server they run); null: this machine's. */
  machines: string[] | null;
};
/** What a harness can do (src/harness/harness.ts, Supports). veto "hard": Radar's guardrails can stop any tool call. */
export type Supports = {
  veto: "hard" | "advisory" | "none";
  steer: boolean;
  effort: boolean;
  cost: boolean;
  rateLimits: boolean;
  resume: boolean;
  background: boolean;
  mcp: boolean;
};
export type HarnessNode = {
  name: string;
  label: string;
  supports: Supports | null;
  notes: string[];
  warning: string | null;
  installed: boolean;
  ready: boolean;
  detail: string;
  version?: string;
  enabled: boolean;
  connections: ConnectionNode[];
};
export type RouteState = {
  route: string;
  harness: string;
  model: string | null;
  account: string;
  state: "ok" | "off" | "held" | "capped" | "missing" | "not-installed";
  why: string | null;
  warning: string | null;
  data: DataUse;
  offer: Offer | null;
  stats: Scorecard | null;
};
export type RoleView = { name: string; description: string; tier: "frontier" | "small"; own: boolean; from: string; routes: RouteState[] };
export type ModelsView = {
  tree: HarnessNode[];
  legacy: { active: boolean; harness: string; frontier: string; small: string };
  defaults: RouteState[];
  groups: { name: string; about: string; roles: RoleView[] }[];
  /** A connection's hold (model null), or one model's own on its connection. */
  holds: { account: string; model: string | null; until: number; why: string; kind: string }[];
  usage: { route: string; runs: number; usd: number }[];
  discovery: { at: number };
  privacy: { noTraining: boolean; openRouterRouting: boolean };
};
export type TestResult = { ok: boolean; route: string; ms: number; usd: number; toolCall: boolean; text: string; error: string | null };
export type CatalogOp =
  | { op: "switch"; target: string; on: boolean | null; effort?: Effort }
  | { op: "mode"; connection: string; mode: "all" | "pick" | null }
  | { op: "budgets"; connection: string; budgets: Budget[] }
  | { op: "note"; target: string; notes?: string; tags?: string[] }
  | { op: "add"; connection: string; model: string }
  | { op: "privacy"; noTraining: boolean }
  | { op: "checked"; connection: string; on: boolean };

// ------------------------------------------------------------------------------------------------- roles (src/roles/edit.ts)
export type RoleInfo = {
  name: string;
  description: string;
  kind: "worker" | "system";
  tools: string[];
  tier: "frontier" | "small";
  domains: string[];
  skills: string[];
  readOnly: boolean;
  commits: boolean;
  configures: string[];
  persona: boolean;
  budget: number;
  body: string;
  /** A script role's commands, run instead of an agent; null for an agent's role. */
  script: string[] | null;
  layer: "app" | "module" | "plugin" | "home" | "project";
  builtIn: boolean;
  /** Where the copy in use came from (src/lib/layers.ts, Origin). */
  origin: "built-in" | "yours" | "added" | "made by Radar" | "this repo's";
  path: string;
};
export type RoleChange = { seq: number; at: number; actor: string; role: string; what: string };

// ------------------------------------------------------------------------------------------------- home (src/ui/home.ts)
export type HomeStream = {
  name: string;
  title: string;
  goal: string;
  milestone: string;
  done_when: string;
  total: number;
  done: number;
  running: number;
  ready: number;
  waiting: number;
  failed: number;
  queued: number;
  cancelled: number;
  held: StreamDrive["held"];
  overdue: boolean;
  starved: boolean;
  autonomy: StreamDrive["autonomy"];
  news: StreamDrive["news"];
};
export type HomeWorker = {
  ticket: string;
  title: string;
  role: string;
  machine: string;
  route: string | null;
  started: number;
  stream: string | null;
};
/** New PRs default to only watched: who switched it and when, and how many of Radar's PRs need work because of it. */
export type WatchOnly = { at: number | null; by: string | null; idle: number };
export type HomePr = { key: string; title: string; url: string; ticket: string | null; kind: "ours" | "review"; why: string };
export type Broken = {
  kind: "invariant" | "hold-overdue" | "held" | "capped" | "failing";
  /** On an invariant's item: its name, what Acknowledge names (`at` is the break it covers). */
  invariant?: string;
  text: string;
  href: string;
  at: number;
  until: number | null;
};
export type HomeSummary = {
  at: number;
  inbox: {
    count: number;
    byKind: Partial<Record<Kind, number>>;
    top: { kind: Kind; label: string; id: string; title: string; since: number; ticket: string | null } | null;
  };
  broken: Broken[];
  streams: HomeStream[];
  workers: { running: number; max: number; byMachine: { machine: string; running: number }[]; list: HomeWorker[] };
  prs: { open: number; yours: HomePr[]; fixing: number; waiting: number; watchOnly: WatchOnly | null };
  machines: {
    total: number;
    online: number;
    offline: { name: string; lastSeen: number | null }[];
    off: string[];
    unhealthy: { machine: string; repo: string; step: string; until: number }[];
    strained: { machine: string; alerts: string[] }[];
  };
  usage: { today: { tokens: number; activeMs: number; requests: number }; week: { tokens: number; activeMs: number; requests: number } };
};

// ------------------------------------------------------------------------------------------------- talking to Radar (src/lead/chat.ts)
export type LeadState = "idle" | "working" | "waiting" | "no-tab" | "unknown";
export type LeadStatus = { state: LeadState; agent: string | null; pane: string | null; draft: boolean; queued: number; says: string };
export type LeadSession = {
  harness: string | null;
  label: string | null;
  /** The configuration Radar runs on now (harness/connection/model@effort). */
  route: string | null;
  /** Changes when Radar starts another conversation or switches harness: the panel reads its conversation again. */
  key: string;
  id: string | null;
  file: string | null;
  readable: boolean;
  why: string | null;
};
export type LeadMessage = {
  id: string;
  at: number;
  by: string;
  text: string;
  state: "queued" | "typed" | "dropped";
  typedAt: number | null;
  why: string | null;
  seen: boolean;
};
export type Lead = {
  status: LeadStatus;
  session: LeadSession;
  messages: LeadMessage[];
  last: { said: string | null; at: number | null; step: string | null; stepAt: number | null };
};
export type FoldItem =
  | { n: number; kind: "person"; at: number | null; text: string }
  | { n: number; kind: "radar"; at: number | null; text: string; html?: string }
  | { n: number; kind: "failed"; at: number | null; text: string }
  | { n: number; kind: "note"; at: number | null; text: string; from: string }
  | {
      n: number;
      kind: "tool";
      at: number | null;
      id: string;
      name: string;
      line: string;
      input: string;
      result: string | null;
      error: boolean;
    }
  | { n: number; kind: "compacted"; at: number | null };
export type LeadTranscript = { session: LeadSession; version: string; items: FoldItem[] };
export type RolesView = { roles: RoleInfo[]; tools: string[]; skills: string[]; history: RoleChange[] };
export type RolePatch = Partial<{
  description: string;
  kind: string;
  prompt: string;
  tier: string;
  skills: string[];
  domains: string[];
  budget: number;
  tools: string[];
  read_only: boolean;
}>;

/** /api/workflows/flow (the workflows module): each stage, the role it runs for the work in view and why, its edges
 *  and numbers, and the workflows. */
export type FlowRule = { role: string; when?: { state?: string[]; checks?: string; labels?: string[]; title?: string } };
/** A state a stage's work can be in (src/prs/work-types.ts), which a rule may test. */
export type WorkState = { id: string; about: string; ends?: true };
export type FlowWorkflow = {
  name: string;
  version: number;
  title: string;
  about: string;
  streams: string[];
  repos: string[];
  stages: Record<string, FlowRule[]>;
  locked: number;
  off: number;
  updated_by: string;
  updated_at: number;
};
export type FlowNumbers = {
  stage: string;
  role: string;
  workflow: string | null;
  runs: number;
  back: number;
  failed: number;
  fresh: number;
  cached: number;
  minutes: number;
  after: { tickets: number; fresh: number; rounds: number; stepbacks: number } | null;
};
export type FlowStage = {
  id: string;
  title: string;
  about: string;
  runs: "ticket" | "oneshot";
  readOnly: boolean;
  gated: boolean;
  defaultRole: string;
  role: string;
  why: string;
  workflow: string | null;
  next: { to: string; when: string }[];
  /** Absent from a server older than state conditions. */
  states?: WorkState[];
  numbers: FlowNumbers[];
};
export type Flow = { days: number; ends: Record<string, string>; stages: FlowStage[]; workflows: FlowWorkflow[] };

/** A workflow document (workflow/1, the flows module): typed nodes, the edges on the node they lead to (`after`), and
 *  the ends a run reaches. The server checks it; the UI only draws it. */
export type WfNode = {
  type: string;
  title?: string;
  params?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  outputs?: Record<string, { type: string; about?: string }>;
  outcomes?: string[];
  after?: string[];
  join?: "any" | "all" | { n: number };
  policy?: { timeout?: string; retry?: { max: number; on?: string[] } };
  contract?: Record<string, string>;
  nodes?: Record<string, WfNode>;
  exits?: Record<string, string[]>;
};
export type WfMetric = { name: string; ends?: string[]; measure?: string; want: "high" | "low"; target?: number; limit?: number };
export type WfDoc = {
  radar: string;
  title: string;
  about?: string;
  goal?: { about: string; metric?: WfMetric; guardrails?: WfMetric[] };
  inputs?: Record<string, { type: string; about?: string; default?: unknown; sensitive?: boolean }>;
  nodes: Record<string, WfNode>;
  ends: Record<string, string[]>;
  limits?: { steps?: number };
};
/** One thing the checker found: where (`nodes.fix.params.title`), what, and often how to fix it. */
export type WfProblem = { path: string; code: string; message: string; fix?: string; level: "error" | "warning" };
export type WfMetricValue = {
  name: string;
  value: number | null;
  share: boolean;
  want: "high" | "low";
  target?: number;
  limit?: number;
  ok: boolean | null;
};
export type WfNodeNumbers = {
  node: string;
  ran: number;
  outcomes: Record<string, number>;
  minutes: number | null;
  cost: number;
  contract: number | null;
};
export type WfNumbers = {
  runs: number;
  ends: Record<string, number>;
  stuck: number;
  stopped: number;
  running: number;
  minutes: number | null;
  cost: number;
  metric: WfMetricValue | null;
  guardrails: WfMetricValue[];
  nodes: WfNodeNumbers[];
  /** How often each outcome (`<node>.<outcome>`) led on, as a count and a share of the node's ends. */
  edges: WfEdgeNumbers[];
};
export type WfEdgeNumbers = { from: string; to: string[]; taken: number; share: number };
export type WfTrigger = { node: string; type: string; today: number; max: number; state: Record<string, unknown> };
export type WfFlow = {
  name: string;
  /** The version shown: the live one, else the newest. */
  version: number;
  live: number | null;
  latest: number;
  title: string;
  about: string;
  by: string;
  at: number;
  why: string;
  locked: boolean;
  doc: WfDoc;
  /** The document as `radar flow show` writes it. */
  text: string;
  problems: WfProblem[];
  triggers: WfTrigger[];
  numbers: WfNumbers;
};
export type WfRunNode = {
  node: string;
  scope: string;
  status: "running" | "ended" | "skipped" | "cancelled";
  outcome: string | null;
  attempt: number;
  ticket: string | null;
  ask: string | null;
  run: string | null;
  error: string | null;
};
export type WfRun = {
  id: string;
  workflow: string;
  version: number;
  title: string;
  by: string;
  trigger: string | null;
  status: "running" | "ended" | "stuck" | "stopped";
  end: string | null;
  why: string | null;
  started_at: number;
  ended_at: number | null;
  nodes: WfRunNode[];
};
export type WfView = { flows: WfFlow[]; runs: WfRun[] };
export type WfVersion = {
  name: string;
  version: number;
  by: string;
  at: number;
  why: string;
  hypothesis: string | null;
  parent: number | null;
};
/** What a save, edit or check answers: a refused one has `ok: false` and every problem. */
/** A workflow to start from (`radar flow starters`): what it does, the parts of the language it shows, and its document. */
export type WfStarter = { id: string; title: string; about: string; shows: string[]; doc: unknown };

export type WfSaved = {
  ok: boolean;
  error?: string;
  problems?: WfProblem[];
  version?: number;
  live?: boolean;
  warnings?: WfProblem[];
  changes?: string[];
};

/** A plugin as the Plugins page shows it (src/plugins/web.ts). */
export type PluginStatus = "ready" | "installable" | "unavailable";
export type PluginPage = {
  name: string;
  title: string;
  description?: string;
  refresh?: string;
  url: string;
  builtAt: number | null;
  refreshing: boolean;
  problem: string | null;
};
/** A command Radar ran for a plugin in the background: a job's, or a page's refresh. */
export type PluginRun = {
  id: string;
  plugin: string;
  job: string | null;
  words: string[];
  started_at: number;
  ended_at: number | null;
  exit_code: number | null;
  status: "running" | "ok" | "failed" | "lost";
  tail: string;
};
export type PluginAction = { who: "you" | "you or Radar"; do: string; why: string };
export type PluginSummary = {
  name: string;
  displayName: string;
  tagline: string;
  description: string;
  version: string | null;
  author: { name: string; url: string | null } | null;
  license: string | null;
  keywords: string[];
  category: string;
  color: string | null;
  icon: string | null;
  screenshots: string[];
  useFor: string[];
  examples: string[];
  links: { label: string; url: string }[];
  privacy: string | null;
  hasReadme: boolean;
  origin: "built-in" | "added" | "made by Radar" | "yours" | "this repo's";
  overrides: boolean;
  enabled: boolean;
  kind: "plugin" | "skill";
  status: PluginStatus;
  next: PluginAction | null;
  skills: { name: string; description: string }[];
  roles: string[];
  servers: string[];
  commands: string[];
  jobs: string[];
  pages: PluginPage[];
  usedBy: string[];
  source: { kind: string; source: string; ref: string | null; sha: string | null; updatedAt: number } | null;
  problems: { level: "error" | "warning"; where: string; says: string }[];
};
export type PluginsView = { plugins: PluginSummary[]; duplicates: { name: string; root: string }[]; person: boolean };
export type PluginFinding = { kind: string; what: string; status: PluginStatus; fix?: string };
export type PluginDetail = Omit<PluginSummary, "jobs"> & {
  readme: string | null;
  readmeHtml: string | null;
  root: string;
  data: string;
  check: {
    status: PluginStatus;
    findings: PluginFinding[];
    skills: { name: string; status: PluginStatus; findings: PluginFinding[]; attended: boolean; compatibility: string | null }[];
  };
  actions: PluginAction[];
  settings: {
    key: string;
    title: string;
    description: string;
    type: string;
    required: boolean;
    sensitive: boolean;
    set: boolean;
    value: string | null;
  }[];
  jobs: {
    name: string;
    skill: string | null;
    brief: string | null;
    run: string[] | null;
    every: string | null;
    next: number | null;
    problem: string | null;
    lastTicket: string | null;
  }[];
  runs: string[];
  history: PluginRun[];
  access: PluginAccess;
  person: boolean;
};

/** What a plugin asks to use of the person's connected services, and whether they approved it. */
export type PluginAccess = {
  asks: { service: string; access: "read" | "write"; words: string; fresh: boolean }[];
  pending: boolean;
  approved: { by: string; at: number } | null;
};
