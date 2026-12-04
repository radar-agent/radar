// The fleet's shapes (src/ui/fleet.ts, /api/fleet) and machine vitals (src/machines/vitals.ts, /api/machines), with the
// small formatters the fleet, team and machine views share.
import type { Tone } from "./api";

export type EvKind = "filed" | "queued" | "claimed" | "asked" | "answered" | "told" | "handback" | "round" | "gate" | "released";
export type LaneEvent = {
  seq: number;
  at: number;
  lane: string;
  kind: EvKind;
  ticket: string | null;
  text: string;
  actor: string;
  to: string | null;
};
export type Delegation = {
  ticket: string;
  kind: "filed" | "queued";
  from: string;
  fromSeq: number;
  fromAt: number;
  to: string;
  toSeq: number;
  toAt: number;
};
export type Span = {
  lane: string;
  ticket: string;
  epoch: number;
  start: number;
  end: number | null;
  outcome: string | null;
  route: string | null;
};
export type FleetAgent = {
  id: string;
  ticket: string;
  title: string;
  stream: string | null;
  role: string;
  route: string | null;
  machine: string | null;
  tone: Tone;
  status: string;
  running: boolean;
  runs: number;
  started: number | null;
  ms: number;
  tokens: number;
  steps: number;
  context: number | null;
  window: number | null;
  contextAt: number | null;
  live: boolean;
  lastAt: number;
};
export type WorkItem = {
  id: string;
  title: string;
  tone: Tone;
  status: string;
  phase: "in_progress" | "pending" | "done";
  stream: string | null;
  role: string;
  waitsOn: "you" | "radar" | null;
  by: string | null;
  at: number | null;
  agent: string | null;
  brief: string;
};
export type Fleet = {
  since: number;
  until: number;
  range: string;
  stream: string | null;
  radar: {
    state: "working" | "idle";
    lastAt: number | null;
    doing: string;
    filed: number;
    queued: number;
    answered: number;
    told: number;
    waiting: { asks: number; review: number };
    context: { tokens: number; window: number | null; at: number } | null;
  };
  streams: { name: string; title: string; agents: string[] }[];
  agents: FleetAgent[];
  events: LaneEvent[];
  delegations: Delegation[];
  spans: Span[];
  items: WorkItem[];
  tiles: { agents: number; running: number; items: number; messages: number };
  hiddenAgents: number;
  gaps: string[];
};

export type DockerReading = { used: number; free: number | null; max: number; floor: number; at: number };
export type Vitals = {
  at: number;
  cpu: number | null;
  cores: number;
  mem: { used: number; total: number };
  disk: { used: number; total: number; free: number; min: number } | null;
  load: [number, number, number];
  uptime: number;
  docker: DockerReading | null;
  prunes: { at: number; freed: number; before: number; after: number }[];
};
export type SparkPoint = [number, number | null, number, number | null];

export const RANGES = ["6h", "24h", "3d", "7d"] as const;

export const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
export const fmtPct = (p: number | null) => (p === null ? "—" : p >= 10 || p === 0 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`);
export const fmtGB = (b: number) =>
  b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e11 ? 0 : 1)} GB` : `${Math.round(b / 1e6)} MB`;
export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}
export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const dayClock = (ms: number) =>
  new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** How full a context or a resource is, as the status palette says it: fine, getting full, nearly full. */
export const pressure = (p: number | null): "ok" | "warn" | "high" => (p === null || p < 70 ? "ok" : p < 90 ? "warn" : "high");
export const pressureVar = (p: number | null) =>
  ({ ok: "var(--color-status-done)", warn: "var(--color-status-working)", high: "var(--color-status-failed)" })[pressure(p)];

export const EV_LABEL: Record<EvKind, string> = {
  filed: "Filed",
  queued: "Queued",
  claimed: "Claimed",
  asked: "Asked",
  answered: "Answered",
  told: "Told",
  handback: "Handed back",
  round: "PR round",
  gate: "Review gate",
  released: "Released",
};
/** What kind of thing happened, as a series: the style's chart colours in their fixed order (the status colours are
 *  for where a ticket stands). Each marker has its icon too, never colour alone. */
export const EV_GROUP: Record<EvKind, "delegation" | "message" | "run" | "gate" | "handback" | "round" | "end"> = {
  filed: "delegation",
  queued: "delegation",
  asked: "message",
  answered: "message",
  told: "message",
  claimed: "run",
  gate: "gate",
  handback: "handback",
  round: "round",
  released: "end",
};
export const GROUP_LABEL = {
  delegation: "Filed or queued",
  message: "Asks, answers, tells",
  run: "Claimed",
  gate: "Review gate",
  handback: "Handed back",
  round: "PR rounds",
  end: "Released",
} as const;
const GROUP_VAR = {
  delegation: "var(--color-chart-1)",
  message: "var(--color-chart-2)",
  run: "var(--color-chart-3)",
  gate: "var(--color-chart-4)",
  handback: "var(--color-chart-6)",
  round: "var(--color-chart-7)",
  end: "var(--muted-foreground)",
} as const;
export const EV_VAR = Object.fromEntries(Object.entries(EV_GROUP).map(([k, g]) => [k, GROUP_VAR[g]])) as Record<EvKind, string>;
export const groupVar = (g: keyof typeof GROUP_VAR) => GROUP_VAR[g];
