// Machines: where workers run and how each machine is doing. Counts that filter, a table (or cards) of every machine
// with its vitals (src/machines/vitals.ts: the hub samples itself, worker machines send theirs with each poll), and a
// machine expands into its runs, its Docker prunes, sparklines and its settings. What needs a look sorts first; a
// healthy machine is one quiet row. Machines join through the hub (Add a worker machine), never over SSH.
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CopyIcon,
  LaptopIcon,
  LayoutGridIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  TableIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Meter, Sparkline, Tile } from "@/components/fleet/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { api, R, useAction } from "@/lib/api";
import { clock, dayClock, fmtDur, fmtGB, pct, type SparkPoint, type Vitals } from "@/lib/fleet";
import { href } from "@/lib/router";
import { ago, agoText, cn } from "@/lib/utils";

type MachineView = {
  name: string;
  kind: "local" | "node";
  host: string | null;
  enabled: boolean;
  max_workers: number | null;
  cpus: number | null;
  ram_gb: number | null;
  vram_gb: number | null;
  gpu: string | null;
  labels: string[];
  notes: string;
  live: { free_gb: number; hostname: string; detected: { cpus: number; ram_gb: number; gpu: string | null } } | null;
  workers: { ticket: string; route: string | null; started_at: number; title: string }[];
  checkouts: { repo: string; n: number; busy: number }[];
  models: {
    harnesses: {
      name: string;
      label: string;
      installed: boolean;
      ready: boolean;
      detail: string;
      connections: { id: string; name: string; models: number; custom: boolean }[];
    }[];
  } | null;
  online: boolean;
  version: string | null;
  refused: string | null;
  last_seen: number | null;
  harnesses: string[] | null;
  unhealthy: { repo: string; step: string; retry_at: number; last: string }[];
  vitals: Vitals | null;
  spark: SparkPoint[];
  alerts: string[];
};
type View = { maxWorkers: number; version: string; hubPort: number; sampledAt: number | null; machines: MachineView[] };
type Joined = { name: string; code: string; command: string; expires: number; url: string; warning: string | null };

type State = "online" | "alerting" | "offline";
const stateOf = (m: MachineView): State => (!m.online ? "offline" : m.alerts.length ? "alerting" : "online");
const STATE_VAR: Record<State, string> = {
  online: "var(--color-status-done)",
  alerting: "var(--color-status-working)",
  offline: "var(--color-status-failed)",
};
const STATE_LABEL: Record<State, string> = { online: "online", alerting: "needs a look", offline: "offline" };
const capOf = (m: MachineView, max: number) => (m.kind === "node" ? (m.max_workers ?? max) : Math.min(m.max_workers ?? max, max));
const nameOf = (m: MachineView) => (m.kind === "local" ? "This machine" : m.name);

const memP = (v: Vitals | null) => (v ? pct(v.mem.used, v.mem.total) : null);
const diskP = (v: Vitals | null) => (v?.disk ? pct(v.disk.used, v.disk.total) : null);
const dockerP = (v: Vitals | null) => (v?.docker?.max ? pct(v.docker.used, v.docker.max) : null);

type SortKey = "status" | "name" | "cpu" | "mem" | "disk" | "docker" | "load" | "runs" | "uptime" | "seen";
/** Columns that show only when the table is wide enough (runs and last heard sit under the status until then). */
const WIDE = new Set<SortKey>(["load", "runs", "uptime", "seen"]);
const fmtLoad = (l: number[]) => l.map((x) => x.toFixed(2)).join(" / ");
const METER = "min-w-[3rem]";
/** Columns drawn as meters: a set width each, so their bars stay readable whatever the names around them. */
const METERED = new Set<SortKey>(["cpu", "mem", "disk", "docker"]);
const SORTS: { key: SortKey; label: string }[] = [
  { key: "status", label: "Status" },
  { key: "name", label: "Name" },
  { key: "cpu", label: "CPU" },
  { key: "mem", label: "Memory" },
  { key: "disk", label: "Disk" },
  { key: "docker", label: "Docker" },
  { key: "load", label: "Load" },
  { key: "runs", label: "Runs" },
  { key: "uptime", label: "Uptime" },
  { key: "seen", label: "Last heard" },
];
const RANK: Record<State, number> = { offline: 0, alerting: 1, online: 2 };
function sortValue(m: MachineView, k: SortKey): number | string {
  const v = m.online ? m.vitals : null;
  switch (k) {
    case "status":
      return RANK[stateOf(m)];
    case "name":
      return nameOf(m).toLowerCase();
    case "cpu":
      return v?.cpu ?? -1;
    case "mem":
      return memP(v) ?? -1;
    case "disk":
      return diskP(v) ?? -1;
    case "docker":
      return dockerP(v) ?? -1;
    case "load":
      return v?.load[0] ?? -1;
    case "runs":
      return m.workers.length;
    case "uptime":
      return v?.uptime ?? -1;
    case "seen":
      return m.last_seen ?? 0;
  }
}

export function Machines() {
  const v = useQuery<View>({ queryKey: ["/api/machines"], queryFn: () => api<View>("/api/machines"), refetchInterval: 20_000 });
  const [filter, setFilter] = useState<State | "all">("all");
  const [hoverTile, setHoverTile] = useState<State | "all" | null>(null);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "status", desc: false });
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  const [layout, setLayout] = useState<"table" | "cards">(() => (window.matchMedia("(max-width: 767px)").matches ? "cards" : "table"));
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const machines = v.data?.machines ?? [];
  const count = (s: State) => machines.filter((m) => stateOf(m) === s).length;
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = machines.filter(
      (m) =>
        (filter === "all" || stateOf(m) === filter) &&
        (!needle ||
          [m.name, m.host ?? "", m.live?.hostname ?? "", ...m.labels, m.gpu ?? "", m.version ?? "", ...(m.harnesses ?? [])]
            .join(" ")
            .toLowerCase()
            .includes(needle)),
    );
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
      return (sort.desc ? -c : c) || nameOf(a).localeCompare(nameOf(b));
    });
  }, [machines, filter, q, sort]);
  const lit = (m: MachineView) => hoverTile !== null && (hoverTile === "all" || stateOf(m) === hoverTile);
  const pick = (s: State | "all") => setFilter((f) => (f === s ? "all" : s));
  const toggle = (name: string) => setOpen((o) => (o === name ? null : name));
  const header = (key: SortKey) => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" && key !== "status" }));

  return (
    <>
      <PageHeader
        title="Machines"
        sub="Where workers run, and how each machine is doing. Radar coordinates from this one; worker machines join it to run more workers, each with its own checkouts, test services, agents and logins."
      />
      {v.isLoading || !v.data ? (
        <Skeleton className="h-80" />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            <Tile
              label="Machines"
              value={machines.length}
              active={filter === "all"}
              onClick={() => setFilter("all")}
              onHover={(on) => setHoverTile(on ? "all" : null)}
            />
            <Tile
              label="Online"
              value={count("online")}
              tone={STATE_VAR.online}
              active={filter === "online"}
              onClick={() => pick("online")}
              onHover={(on) => setHoverTile(on ? "online" : null)}
            />
            <Tile
              label="Needs a look"
              value={count("alerting")}
              tone={STATE_VAR.alerting}
              active={filter === "alerting"}
              onClick={() => pick("alerting")}
              onHover={(on) => setHoverTile(on ? "alerting" : null)}
            />
            <Tile
              label="Offline"
              value={count("offline")}
              tone={STATE_VAR.offline}
              active={filter === "offline"}
              onClick={() => pick("offline")}
              onHover={(on) => setHoverTile(on ? "offline" : null)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-xs">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name, host, labels, harness…"
                className="h-8 pl-8 text-sm"
                aria-label="Search machines"
              />
              {q ? (
                <button
                  type="button"
                  onClick={() => setQ("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
                  aria-label="Clear the search"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              <select
                value={sort.key}
                onChange={(e) => setSort((s) => ({ ...s, key: e.target.value as SortKey }))}
                aria-label="Sort by"
                className="h-8 rounded-lg border bg-background px-2 text-sm"
              >
                {SORTS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
              <Button
                size="icon-sm"
                variant="outline"
                onClick={() => setSort((s) => ({ ...s, desc: !s.desc }))}
                aria-label={sort.desc ? "Descending" : "Ascending"}
              >
                {sort.desc ? <ArrowDownIcon /> : <ArrowUpIcon />}
              </Button>
            </div>
            <fieldset className="ml-auto flex min-w-auto rounded-lg border p-0.5" aria-label="Show as">
              {(["table", "cards"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLayout(l)}
                  aria-pressed={layout === l}
                  className={cn(
                    "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors",
                    layout === l && "bg-accent text-heading",
                  )}
                >
                  {l === "table" ? <TableIcon className="size-3.5" /> : <LayoutGridIcon className="size-3.5" />}
                  {l === "table" ? "Table" : "Cards"}
                </button>
              ))}
            </fieldset>
          </div>

          {!shown.length ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">No machine matches.</p>
          ) : layout === "table" && !narrow ? (
            <div className="@container overflow-x-auto rounded-lg border bg-card">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b text-left">
                    {(
                      [
                        ["name", "Machine"],
                        ["status", "Status"],
                        ["cpu", "CPU"],
                        ["mem", "Memory"],
                        ["disk", "Disk"],
                        ["docker", "Docker"],
                        ["load", "Load"],
                        ["runs", "Runs"],
                        ["uptime", "Uptime"],
                        ["seen", "Last heard"],
                      ] as [SortKey, string][]
                    ).map(([k, l]) => (
                      <th
                        key={k}
                        className={cn("px-3 py-2 font-normal", WIDE.has(k) && "hidden @5xl:table-cell", METERED.has(k) && "w-28")}
                        aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : "none"}
                      >
                        <button
                          type="button"
                          onClick={() => header(k)}
                          className={cn(
                            "plot-label flex items-center gap-1 text-muted-foreground hover:text-heading",
                            sort.key === k && "text-heading",
                          )}
                        >
                          {l}
                          {sort.key === k ? sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" /> : null}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((m) => (
                    <Fragment key={m.name}>
                      <Row
                        m={m}
                        max={v.data.maxWorkers}
                        open={open === m.name}
                        lit={lit(m)}
                        dim={hoverTile !== null && !lit(m)}
                        onToggle={() => toggle(m.name)}
                      />
                      {open === m.name ? (
                        <tr>
                          <td colSpan={10} className="border-b bg-muted/20 p-0">
                            {/* w-0 min-w-full: the detail fills the row but never widens the table */}
                            <div className="w-0 min-w-full">
                              <Detail m={m} maxWorkers={v.data.maxWorkers} />
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((m) => (
                <Fragment key={m.name}>
                  <MachineTile
                    m={m}
                    max={v.data.maxWorkers}
                    open={open === m.name}
                    lit={lit(m)}
                    dim={hoverTile !== null && !lit(m)}
                    onToggle={() => toggle(m.name)}
                  />
                  {open === m.name ? (
                    <div className="rounded-lg border bg-card sm:col-span-2 xl:col-span-3">
                      <Detail m={m} maxWorkers={v.data.maxWorkers} />
                    </div>
                  ) : null}
                </Fragment>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {v.data.sampledAt ? <>Last sample {clock(v.data.sampledAt)} · </> : null}this machine samples itself every 20 s; worker machines
            send theirs with each poll. Click a machine for its runs, prunes and settings.
          </p>
          <AddMachine version={v.data.version} hubPort={v.data.hubPort} />
        </div>
      )}
    </>
  );
}

function StatusPill({ m }: { m: MachineView }) {
  const s = stateOf(m);
  const pill = (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap">
      <span className="size-1.5 rounded-full" style={{ background: STATE_VAR[s] }} />
      {STATE_LABEL[s]}
      {!m.enabled && m.online ? " · off" : ""}
    </span>
  );
  return m.alerts.length ? (
    <Tip
      label={
        <ul>
          {m.alerts.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      }
    >
      {pill}
    </Tip>
  ) : (
    pill
  );
}

/** The metrics of a machine, or "—" for one that's offline (its last numbers would be stale). */
function metrics(m: MachineView, stacked = false) {
  const v = m.online ? m.vitals : null;
  // In the table each meter has a narrow column: its figure sits above its bar. On a card it sits beside it.
  const look = stacked ? { stacked } : { className: METER };
  return {
    v,
    cpu: <Meter {...look} value={v?.cpu ?? null} label="CPU" detail={v ? `${v.cores} cores` : undefined} />,
    mem: <Meter {...look} value={memP(v)} label="Memory" detail={v ? `${fmtGB(v.mem.used)} of ${fmtGB(v.mem.total)}` : undefined} />,
    disk: (
      <Meter
        {...look}
        value={diskP(v)}
        label="Disk"
        detail={v?.disk ? `${fmtGB(v.disk.free)} free; Radar wants ${fmtGB(v.disk.min)} free` : undefined}
      />
    ),
    docker: v?.docker ? (
      <Meter
        {...look}
        value={dockerP(v)}
        label="Docker against its budget"
        detail={`${fmtGB(v.docker.used)} of ${fmtGB(v.docker.max)}${v.docker.free !== null ? `, ${fmtGB(v.docker.free)} free on its disk` : ""} · read ${agoText(v.docker.at)}`}
      />
    ) : (
      <span className="font-mono text-xs text-muted-foreground" title="No Docker check has run here yet, or Docker isn't running">
        —
      </span>
    ),
  };
}

function Row({
  m,
  max,
  open,
  lit,
  dim,
  onToggle,
}: {
  m: MachineView;
  max: number;
  open: boolean;
  lit: boolean;
  dim: boolean;
  onToggle: () => void;
}) {
  const s = stateOf(m);
  const x = metrics(m, true);
  const dash = <span className="font-mono text-xs text-muted-foreground">—</span>;
  const heard =
    m.kind === "local" ? (
      "now"
    ) : m.last_seen ? (
      <Tip label={`Last heard from ${dayClock(m.last_seen)}`}>
        <span>{agoText(m.last_seen)}</span>
      </Tip>
    ) : (
      "never"
    );
  return (
    <tr
      tabIndex={0}
      aria-expanded={open}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
      className={cn(
        "cursor-pointer border-b outline-none transition-[background-color,opacity] hover:bg-muted/40 focus-visible:bg-muted/60",
        open && "bg-muted/30",
        lit && "bg-accent/50",
        dim && "opacity-45",
      )}
      style={{ boxShadow: s !== "online" ? `inset 3px 0 0 ${STATE_VAR[s]}` : undefined }}
    >
      <td className="px-3 py-2">
        <div className="flex items-center gap-2">
          <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          {m.kind === "local" ? (
            <LaptopIcon className="size-4 shrink-0 text-primary" />
          ) : (
            <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="max-w-[11rem] min-w-0 @5xl:max-w-[16rem]">
            <div className="truncate text-heading">{nameOf(m)}</div>
            <div className="truncate font-mono text-[0.68rem] text-muted-foreground">
              {m.kind === "local" ? (m.live?.hostname ?? "local") : (m.host ?? "hasn't joined")}
            </div>
          </div>
        </div>
      </td>
      <td className="px-3 py-2">
        <StatusPill m={m} />
        {/* Runs and when it was last heard from, here until the table is wide enough for their own columns. */}
        <div className="mt-0.5 font-mono text-[0.65rem] whitespace-nowrap text-muted-foreground @5xl:hidden">
          {m.online ? (
            <>
              <span className={m.workers.length ? "text-heading" : undefined}>
                {m.workers.length}/{capOf(m, max)}
              </span>{" "}
              running ·{" "}
            </>
          ) : null}
          {heard}
        </div>
      </td>
      <td className="px-3 py-2">{x.v ? x.cpu : dash}</td>
      <td className="px-3 py-2">{x.v ? x.mem : dash}</td>
      <td className="px-3 py-2">{x.v ? x.disk : dash}</td>
      <td className="px-3 py-2">{x.v ? x.docker : dash}</td>
      <td className="hidden px-3 py-2 font-mono text-xs tabular-nums @5xl:table-cell">
        {x.v ? (
          <Tip label={`Load over 1, 5 and 15 minutes: ${fmtLoad(x.v.load)} (${x.v.cores} cores)`}>
            <span>{x.v.load[0].toFixed(2)}</span>
          </Tip>
        ) : (
          dash
        )}
      </td>
      <td className="hidden px-3 py-2 font-mono text-xs tabular-nums @5xl:table-cell">
        {m.online ? (
          <span className={m.workers.length ? "text-heading" : "text-muted-foreground"}>
            {m.workers.length}/{capOf(m, max)}
          </span>
        ) : (
          dash
        )}
      </td>
      <td className="hidden px-3 py-2 font-mono text-xs tabular-nums @5xl:table-cell">{x.v ? fmtDur(x.v.uptime * 1000) : dash}</td>
      <td className="hidden px-3 py-2 font-mono text-xs text-muted-foreground @5xl:table-cell">{heard}</td>
    </tr>
  );
}

function MachineTile({
  m,
  max,
  open,
  lit,
  dim,
  onToggle,
}: {
  m: MachineView;
  max: number;
  open: boolean;
  lit: boolean;
  dim: boolean;
  onToggle: () => void;
}) {
  const s = stateOf(m);
  const x = metrics(m);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "flex flex-col gap-2.5 rounded-lg border bg-card p-3 text-left transition-[border-color,opacity] outline-none hover:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        open && "border-ring",
        lit && "border-ring/70",
        dim && "opacity-45",
      )}
      style={{ boxShadow: s !== "online" ? `inset 3px 0 0 ${STATE_VAR[s]}` : undefined }}
    >
      <div className="flex w-full items-center gap-2">
        {m.kind === "local" ? (
          <LaptopIcon className="size-4 shrink-0 text-primary" />
        ) : (
          <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-heading">{nameOf(m)}</div>
          <div className="truncate font-mono text-[0.68rem] text-muted-foreground">
            {m.kind === "local" ? (m.live?.hostname ?? "local") : (m.host ?? "hasn't joined")}
          </div>
        </div>
        <StatusPill m={m} />
      </div>
      {x.v ? (
        <div className="grid w-full grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-xs">
          <span className="text-muted-foreground">CPU</span>
          {x.cpu}
          <span className="text-muted-foreground">Memory</span>
          {x.mem}
          <span className="text-muted-foreground">Disk</span>
          {x.disk}
          <span className="text-muted-foreground">Docker</span>
          {x.docker}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {m.last_seen
            ? `Not heard from since ${dayClock(m.last_seen)}: its runs come back to the queue when their leases lapse.`
            : "Hasn't connected yet."}
        </p>
      )}
      <div className="flex w-full gap-3 font-mono text-[0.68rem] text-muted-foreground">
        {m.online ? (
          <span>
            <span className="text-heading">{m.workers.length}</span>/{capOf(m, max)} running
          </span>
        ) : null}
        {x.v ? <span>load {x.v.load[0].toFixed(2)}</span> : null}
        {x.v ? <span>up {fmtDur(x.v.uptime * 1000)}</span> : null}
        <span className="ml-auto">{m.kind === "local" ? "now" : m.last_seen ? agoText(m.last_seen) : ""}</span>
      </div>
    </button>
  );
}

/** A machine, expanded: what needs a look, its vitals over the last hour, Docker and its prunes, what runs there, and
 *  its settings. */
function Detail({ m, maxWorkers }: { m: MachineView; maxWorkers: number }) {
  const uid = useId();
  const patch = useAction((p: Record<string, unknown>) => api(R("machine", m.name), { method: "PATCH", body: p }), "Saved");
  const v = m.vitals;
  const series = (i: 1 | 2 | 3) => m.spark.map((p) => [p[0], p[i]] as [number, number | null]);
  return (
    <div className="flex flex-col gap-4 p-4 text-sm">
      {m.alerts.length || m.unhealthy.length ? (
        <div className="flex flex-col gap-1 rounded-md border border-warning/50 bg-warning/5 px-3 py-2">
          {m.refused ? (
            <p className="flex items-start gap-2">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
              Gets no work: {m.refused}.
            </p>
          ) : null}
          {m.unhealthy.map((h) => (
            <p key={h.repo} className="flex items-start gap-2">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>
                No {h.repo} work here until {clock(h.retry_at)}: its {h.step} step failed
                {h.last ? (
                  <>
                    {" "}
                    (<code className="font-mono text-xs">{h.last.slice(0, 140)}</code>)
                  </>
                ) : null}
                . <code className="font-mono text-xs">radar machine recheck {m.name}</code> tries again now.
              </span>
            </p>
          ))}
          {m.alerts
            .filter((a) => !a.startsWith("gets no work") && !/step failed$/.test(a))
            .map((a) => (
              <p key={a} className="flex items-start gap-2">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
                {a[0]?.toUpperCase()}
                {a.slice(1)}.
              </p>
            ))}
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="flex min-w-0 flex-col gap-3">
          <h3 className="plot-label text-muted-foreground">The last hour</h3>
          {(["CPU", "Memory", "Disk"] as const).map((l, i) => (
            <div key={l}>
              <div className="mb-0.5 flex justify-between text-xs">
                <span className="text-muted-foreground">{l}</span>
                <span className="font-mono text-heading">
                  {v && m.online
                    ? i === 0
                      ? v.cpu === null
                        ? "—"
                        : `${Math.round(v.cpu)}%`
                      : i === 1
                        ? `${Math.round(memP(v) ?? 0)}%`
                        : diskP(v) === null
                          ? "—"
                          : `${Math.round(diskP(v) ?? 0)}%`
                    : "—"}
                </span>
              </div>
              <Sparkline points={series((i + 1) as 1 | 2 | 3)} label={l} />
            </div>
          ))}
          {v ? (
            <p className="text-xs text-muted-foreground">
              {v.cores} cores · load {fmtLoad(v.load)} · up {fmtDur(v.uptime * 1000)}
              {v.disk ? ` · ${fmtGB(v.disk.free)} disk free` : ""}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              No sample yet:{" "}
              {m.kind === "local"
                ? "this machine samples itself within 20 s"
                : "it sends one with its next poll (Radar on it may be older than the hub)"}
              .
            </p>
          )}
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="plot-label text-muted-foreground">Docker's disk</h3>
          {v?.docker ? (
            <>
              <Meter value={dockerP(v)} label="Docker against its budget" />
              <p className="text-xs text-muted-foreground">
                {fmtGB(v.docker.used)} used of a {fmtGB(v.docker.max)} budget
                {v.docker.free !== null ? `; ${fmtGB(v.docker.free)} free on its own disk (floor ${fmtGB(v.docker.floor)})` : ""}. Read{" "}
                {agoText(v.docker.at)}.
              </p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              No reading yet: Docker isn't running here, or its budget hasn't been checked (it is every ten minutes while work runs).
            </p>
          )}
          <h4 className="mt-1 text-xs text-muted-foreground">Recent prunes</h4>
          {v?.prunes.length ? (
            <ul className="flex flex-col gap-1 text-xs">
              {v.prunes.map((p) => (
                <li key={p.at} className="flex flex-wrap justify-between gap-x-2">
                  <span className="text-muted-foreground">{dayClock(p.at)}</span>
                  <span className="font-mono text-heading">
                    freed {fmtGB(p.freed)} · {fmtGB(p.before)} → {fmtGB(p.after)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">None in the last week.</p>
          )}
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="plot-label text-muted-foreground">
            Running now · {m.workers.length} of {capOf(m, maxWorkers)}
          </h3>
          {m.workers.length ? (
            <ul className="divide-y rounded-md border">
              {m.workers.map((w) => (
                <li key={w.ticket} className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <a href={href("ticket", w.ticket)} className="shrink-0 font-mono text-xs">
                      {w.ticket}
                    </a>
                    <span className="min-w-0 flex-1 truncate" title={w.title}>
                      {w.title}
                    </span>
                  </div>
                  <div className="flex min-w-0 gap-2 text-xs text-muted-foreground">
                    {w.route ? (
                      <span className="min-w-0 truncate font-mono" title={w.route}>
                        {w.route}
                      </span>
                    ) : null}
                    <span className="shrink-0">for {ago(w.started_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Nothing running.</p>
          )}
          {m.checkouts.length ? (
            <p className="text-xs text-muted-foreground">Checkouts: {m.checkouts.map((c) => `${c.repo} ${c.busy}/${c.n}`).join(" · ")}</p>
          ) : null}
        </section>
      </div>
      <div className="grid gap-4 border-t pt-4 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <label htmlFor={`${uid}-enabled`} className="flex items-center gap-2 text-sm">
            <Switch
              id={`${uid}-enabled`}
              checked={m.enabled}
              onCheckedChange={(on) => patch.mutate({ enabled: on })}
              aria-label="Run workers here"
            />{" "}
            Run workers here
          </label>
          <WorkerCap m={m} maxWorkers={maxWorkers} onSave={(n) => patch.mutate({ max_workers: n })} />
          <Labels labels={m.labels} onSave={(labels) => patch.mutate({ labels })} />
        </div>
        <div className="flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">
            {m.cpus ?? "?"} cores · {m.ram_gb != null ? `${m.ram_gb} GB memory` : "memory unknown"} · {m.gpu ?? "no GPU seen"}
            {m.vram_gb ? ` (${m.vram_gb} GB VRAM)` : ""}
            {m.kind === "node"
              ? ` · ${m.version ? `Radar ${m.version}` : "version unknown"}${m.harnesses?.length ? ` · runs ${m.harnesses.join(", ")}` : ""}`
              : ""}
          </p>
          {m.models ? (
            <div className="flex flex-wrap gap-1.5">
              {m.models.harnesses
                .filter((h) => h.installed)
                .flatMap((h) =>
                  !h.ready
                    ? [
                        <Badge key={h.name} title={h.detail}>
                          {h.label} not ready
                        </Badge>,
                      ]
                    : h.connections.length
                      ? h.connections.map((x) => (
                          <Badge key={`${h.name}/${x.id}`} variant="signal">
                            {x.custom ? "your server: " : `${h.label} · `}
                            {x.name}
                            {x.models ? ` (${x.models})` : ""}
                          </Badge>
                        ))
                      : [
                          <Badge key={h.name} variant="signal">
                            {h.label}
                          </Badge>,
                        ],
                )}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <a href={`${href("r", "machine", m.name)}/edit`} className="text-sm">
              All its settings
            </a>
            {m.models ? (
              <a href="#/models" className="text-sm">
                Which model does what →
              </a>
            ) : null}
            {m.kind === "node" ? <RemoveMachine name={m.name} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function WorkerCap({ m, maxWorkers, onSave }: { m: MachineView; maxWorkers: number; onSave: (n: number | null) => void }) {
  const [v, setV] = useState(m.max_workers == null ? "" : String(m.max_workers));
  const dirty = v !== (m.max_workers == null ? "" : String(m.max_workers));
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v === "" ? null : Number(v));
      }}
    >
      <Label>Workers at once</Label>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={0}
          max={64}
          className="w-24"
          value={v}
          placeholder={String(maxWorkers)}
          onChange={(e) => setV(e.target.value)}
        />
        {dirty ? (
          <Button size="sm" type="submit">
            Save
          </Button>
        ) : null}
        <span className="text-xs text-muted-foreground">
          Empty follows the overall limit ({maxWorkers}). Allow a few GB of memory per worker.
        </span>
      </div>
    </form>
  );
}

function Labels({ labels, onSave }: { labels: string[]; onSave: (l: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const l = draft.trim().toLowerCase();
    if (l && !labels.includes(l)) onSave([...labels, l]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Label>What it has</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        {labels.map((l) => (
          <Badge key={l} variant="secondary" className="gap-1">
            {l}
            <button type="button" onClick={() => onSave(labels.filter((x) => x !== l))} aria-label={`Remove ${l}`}>
              <XIcon className="size-3" />
            </button>
          </Badge>
        ))}
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input
            className="h-7 w-32 text-xs"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="docker, gpu…"
            aria-label="Add a label"
          />
          {draft ? (
            <Button size="xs" type="submit" variant="outline">
              <PlusIcon /> Add
            </Button>
          ) : null}
        </form>
      </div>
      <span className="text-xs text-muted-foreground">
        A ticket labelled <code className="font-mono">needs:gpu</code> runs only on a machine labelled{" "}
        <code className="font-mono">gpu</code>.
      </span>
    </div>
  );
}

function RemoveMachine({ name }: { name: string }) {
  const remove = useAction(() => api(`/api/machines/${encodeURIComponent(name)}`, { method: "DELETE" }));
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        if (
          confirm(`Remove ${name}? Its token stops working and nothing new goes to it; work it holds comes back when its lease runs out.`)
        )
          remove.mutate();
      }}
    >
      Remove
    </Button>
  );
}

function AddMachine({ version, hubPort }: { version: string; hubPort: number }) {
  const [name, setName] = useState("");
  const [joined, setJoined] = useState<Joined | null>(null);
  const add = useAction(
    (n: string) => api<Joined>("/api/machines", { method: "POST", body: { name: n } }),
    (r) => {
      setJoined(r);
      return null;
    },
  );
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"));
  return (
    <section className="rounded-lg border border-dashed p-5">
      <div className="flex flex-wrap items-start gap-3">
        <ServerIcon className="mt-1 size-5 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-heading">Add a worker machine</h2>
          <p className="text-sm text-muted-foreground">
            Another computer (a spare laptop, a VM, a GPU box) runs workers for this one. It needs Radar {version}, git, and the agents you
            want it to run, logged in. It connects to this machine on port {hubPort}, which must be running the hub (
            <code className="font-mono">radar</code> opens it).
          </p>
          <form
            className="mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) add.mutate(name.trim().toLowerCase());
            }}
          >
            <Input
              className="w-48"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="its name: gpu-box"
              aria-label="Machine name"
            />
            <Button size="sm" type="submit" disabled={!name.trim() || add.isPending}>
              <PlusIcon /> Make a join code
            </Button>
          </form>
          {joined ? (
            <div className="mt-4 flex flex-col gap-2 rounded-md border bg-card p-4 text-sm">
              <p>
                On <strong>{joined.name}</strong>, run these. The code works once, until {clock(joined.expires)}, and points at {joined.url}
                .
              </p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs">{joined.command}</code>
                <Button size="xs" variant="outline" onClick={() => copy(joined.command)}>
                  <CopyIcon /> Copy
                </Button>
              </div>
              <code className="rounded bg-muted px-2 py-1 font-mono text-xs">radar node run</code>
              {joined.warning ? (
                <p className="flex items-start gap-2 text-muted-foreground">
                  <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
                  {joined.warning}
                </p>
              ) : null}
              <p className="text-muted-foreground">It shows up here once it connects.</p>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
