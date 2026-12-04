// Insights (#/insights): where the tokens and the time go, at the widest scope. The filters live in the address
// (#/insights?since=7d&scope=stream:catalog,role:coder), so a view can be shared and Back undoes a filter. A row in
// any ranking, or a day on the heatmap or the bars, adds itself as a filter: it narrows the page, it doesn't navigate.
import { ChartColumnIcon, ChevronDownIcon, RotateCcwIcon } from "lucide-react";
import { Chip, type Dim, InsightsBody, InsightsSkeleton, RunCards, Seg } from "@/components/Insights";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, PageHeader } from "@/components/ui/misc";
import { type Insights as Data, dayLabel, fmtTokens, parseScope, type Range, scopeString, shortConfig, useInsights } from "@/lib/insights";
import { navigate, useRoute } from "@/lib/router";
import { cn } from "@/lib/utils";

const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
];
const DIMS: { id: Dim; label: string }[] = [
  { id: "stream", label: "Workstream" },
  { id: "repo", label: "Repo" },
  { id: "role", label: "Role" },
  { id: "config", label: "Configuration" },
  { id: "machine", label: "Machine" },
];
const show = (dim: string, v: string) =>
  dim === "stream" && v === "general"
    ? "General"
    : dim === "config"
      ? shortConfig(v)
      : dim === "session"
        ? v.slice(0, 8)
        : v === "(none)"
          ? "none"
          : v;
const KEY_LABEL: Record<string, string> = { day: "day", session: "Radar session", ticket: "ticket", run: "run" };

export function Insights() {
  const route = useRoute();
  const since = (
    (["today", "7d", "30d", "all"] as Range[]).includes(route.params.get("since") as Range) ? route.params.get("since") : "7d"
  ) as Range;
  const scope = parseScope(route.params.get("scope") ?? "");
  const q = useInsights(scopeString(scope), since);
  const go = (next: Record<string, string | undefined>, r: Range = since) => {
    const s = scopeString(Object.fromEntries(Object.entries(next).filter(([, v]) => v)) as Record<string, string>);
    navigate(`/insights?since=${r}${s ? `&scope=${encodeURIComponent(s)}` : ""}`);
  };
  const set = (k: string, v: string | undefined) => go({ ...scope, [k]: v });
  const pick = (dim: Dim, key: string) => set(dim, scope[dim] === key ? undefined : key);
  const d = q.data;
  const filters = Object.entries(scope);
  return (
    <>
      <PageHeader
        title="Insights"
        sub="Where the agents' tokens and time go: every model request and tool call, from the usage ledger. Tokens first, then time."
      />
      <div
        className="sticky top-0 z-20 -mx-4 mb-4 flex flex-wrap items-center gap-2 border-b bg-background/85 px-4 py-2.5 backdrop-blur md:-mx-8 md:px-8"
        role="toolbar"
        aria-label="Filters"
      >
        <Seg
          label="Time range"
          value={scope.day ? ("" as Range) : since}
          onChange={(r) => go({ ...scope, day: undefined }, r)}
          options={RANGES}
        />
        {DIMS.map((dim) => (
          <DimMenu key={dim.id} dim={dim.id} label={dim.label} value={scope[dim.id]} data={d} onPick={(v) => set(dim.id, v)} />
        ))}
        <div className="flex flex-wrap items-center gap-1.5">
          {filters.map(([k, v]) => (
            <Chip key={k} onRemove={() => set(k, undefined)}>
              <span className="text-muted-foreground">{KEY_LABEL[k] ?? DIMS.find((x) => x.id === k)?.label.toLowerCase() ?? k}</span>{" "}
              {k === "day" ? dayLabel(v, { weekday: "short", month: "short", day: "numeric" }) : show(k, v)}
            </Chip>
          ))}
          {filters.length > 1 ? (
            <Button variant="ghost" size="xs" onClick={() => go({})}>
              <RotateCcwIcon /> Clear
            </Button>
          ) : null}
        </div>
        <span
          className={cn("ml-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex", q.isFetching && "text-foreground")}
        >
          <span className={cn("size-1.5 rounded-full bg-primary", q.isFetching && "animate-pulse")} />
          {q.isFetching ? "Updating…" : d ? `${fmtTokens(d.totals.tokens)} tokens · ${d.totals.requests.toLocaleString()} requests` : ""}
        </span>
      </div>
      {q.error ? (
        <Empty icon={<ChartColumnIcon />} title="Insights didn't load">
          {q.error.message}
        </Empty>
      ) : !d ? (
        <InsightsSkeleton />
      ) : !d.totals.requests && !filters.length && since !== "today" && !d.heatmap.some((h) => h.tokens) ? (
        <Empty icon={<ChartColumnIcon />} title="Nothing in the ledger yet">
          Radar records every model request and tool call when a run ends (Claude Code runs, for now). Once agents have worked a ticket or
          two, their tokens and time show here.
        </Empty>
      ) : d.run ? (
        <RunCards d={d} busy={q.isPlaceholderData} onPick={pick} />
      ) : (
        <InsightsBody
          d={d}
          busy={q.isPlaceholderData}
          active={scope}
          onPick={pick}
          day={scope.day}
          onDay={(day) => set("day", scope.day === day ? undefined : day)}
        />
      )}
    </>
  );
}

function DimMenu({
  dim,
  label,
  value,
  data,
  onPick,
}: {
  dim: Dim;
  label: string;
  value?: string;
  data?: Data;
  onPick: (v: string | undefined) => void;
}) {
  const rows = data?.rankings[dim] ?? [];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          className={cn("max-w-48", value && "border-primary/60 text-primary")}
          aria-label={`Filter by ${label.toLowerCase()}`}
        >
          <span className="truncate">{value ? show(dim, value) : label}</span>
          <ChevronDownIcon className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onPick(undefined)} className={cn(!value && "font-medium text-primary")}>
          Any
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {rows.length ? (
          rows.map((r) => (
            <DropdownMenuItem key={r.key} onSelect={() => onPick(r.key)} className={cn(value === r.key && "font-medium text-primary")}>
              <span className="min-w-0 flex-1 truncate" title={r.key}>
                {show(dim, r.key)}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{fmtTokens(r.tokens)}</span>
            </DropdownMenuItem>
          ))
        ) : (
          <DropdownMenuItem disabled>Nothing in this range</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
