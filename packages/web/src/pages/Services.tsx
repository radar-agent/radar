import { PlugIcon, RefreshCwIcon, ScanSearchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { api, type Schedule, type ServiceView, useAction, useApi } from "@/lib/api";
import { ago, cn } from "@/lib/utils";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EVERY = [15, 30, 60, 120, 240, 480, 1440];
const everyLabel = (m: number) => (m < 60 ? `${m} min` : m === 1440 ? "once a day" : `${m / 60} h`);
const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

function ScheduleEditor({ s }: { s: ServiceView }) {
  const save = useAction((p: Partial<Schedule>) => api(`/api/services/${s.id}`, { method: "PATCH", body: p }), "Schedule saved");
  const sc = s.schedule;
  const toggle = (d: number) => {
    const days = sc.days.includes(d) ? sc.days.filter((x) => x !== d) : [...sc.days, d].sort();
    if (days.length) save.mutate({ days });
  };
  const select = "h-8 rounded-md border bg-background px-2 text-sm";
  return (
    <div className="flex flex-col gap-3">
      <div className="text-sm text-muted-foreground">When Radar reads {s.name} (your time zone)</div>
      <div className="flex flex-wrap gap-1">
        {DAYS.map((d, i) => (
          <button
            key={d}
            type="button"
            onClick={() => toggle(i + 1)}
            aria-pressed={sc.days.includes(i + 1)}
            className={cn(
              "h-8 w-11 rounded-md border text-sm transition-colors",
              sc.days.includes(i + 1) ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:border-ring/60",
            )}
          >
            {d}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>from</span>
        <select className={select} value={sc.from} onChange={(e) => save.mutate({ from: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => h).map((h) => (
            <option key={h} value={h} disabled={h >= sc.to}>
              {hour(h)}
            </option>
          ))}
        </select>
        <span>to</span>
        <select className={select} value={sc.to} onChange={(e) => save.mutate({ to: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => h + 1).map((h) => (
            <option key={h} value={h} disabled={h <= sc.from}>
              {hour(h)}
            </option>
          ))}
        </select>
        <span>every</span>
        <select className={select} value={sc.everyMins} onChange={(e) => save.mutate({ everyMins: Number(e.target.value) })}>
          {[...new Set([...EVERY, sc.everyMins])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {everyLabel(m)}
              </option>
            ))}
        </select>
      </div>
    </div>
  );
}

function Options({ s }: { s: ServiceView }) {
  const save = useAction(
    (options: Record<string, string>) => api(`/api/services/${s.id}`, { method: "PATCH", body: { options } }),
    "Saved",
  );
  return (
    <div className="flex flex-col gap-3">
      {s.options.map((o) => (
        <label key={o.key} className="flex flex-col gap-1.5">
          <span className="text-sm text-muted-foreground">{o.label}</span>
          <select
            className="h-8 w-fit rounded-md border bg-background px-2 text-sm"
            value={o.value}
            disabled={save.isPending}
            onChange={(e) => save.mutate({ [o.key]: e.target.value })}
          >
            {o.choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground">{o.doc}</span>
        </label>
      ))}
    </div>
  );
}

function ServiceCard({ s }: { s: ServiceView }) {
  const check = useAction(
    () => api<ServiceView>(`/api/services/${s.id}/check`, { method: "POST" }),
    (r) => (r.status === "connected" ? `${s.name} works${r.account ? ` (${r.account})` : ""}` : `${s.name}: ${r.lastError}`),
  );
  const read = useAction(() => api<{ message: string }>(`/api/services/${s.id}/read`, { method: "POST" }));
  const tone = s.status === "connected" ? "signal" : s.status === "error" ? "destructive" : "outline";
  return (
    <section className="rounded-lg border bg-card p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-lg">{s.name}</h2>
        <Badge variant={tone}>{s.status === "connected" ? "connected" : s.status === "error" ? "not working" : "not connected"}</Badge>
        {s.account ? <span className="text-sm text-muted-foreground">{s.account}</span> : null}
        {s.connected ? (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
              <RefreshCwIcon /> Check
            </Button>
            {s.sources.length ? (
              <Button size="sm" variant="outline" onClick={() => read.mutate()} disabled={read.isPending}>
                <ScanSearchIcon /> {read.isPending ? "Reading…" : "Read now"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{s.doc}</p>
      {s.lastError && s.status === "error" ? (
        <p className="mt-2 text-sm text-destructive">
          {s.lastError} (fix: <code>{s.connect}</code>)
        </p>
      ) : null}
      {!s.connected ? (
        <p className="mt-3 text-sm">
          Connect it from a terminal: <code>{s.connect}</code>. It walks you through it.
        </p>
      ) : null}
      {s.options.length ? (
        <div className="mt-4">
          <Options s={s} />
        </div>
      ) : null}
      {!s.connected || !s.sources.length ? null : (
        <div className="mt-4 grid gap-5 md:grid-cols-[1fr_16rem]">
          <ScheduleEditor s={s} />
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Last read</dt>
            <dd>{s.lastPolledAt ? `${ago(s.lastPolledAt)} ago` : "not yet"}</dd>
            <dt className="text-muted-foreground">Found this week</dt>
            <dd>{s.foundThisWeek}</dd>
            {s.sources.map((x) => [
              <dt key={`${x.id}t`} className="text-muted-foreground">
                Reads
              </dt>,
              <dd key={`${x.id}d`}>{x.doc}</dd>,
            ])}
          </dl>
        </div>
      )}
    </section>
  );
}

export function Services() {
  const q = useApi<ServiceView[]>("/api/services");
  return (
    <>
      <PageHeader title="Services" sub="What Radar reads from, and when. Credentials stay in your vault; agents never see them." />
      {q.isLoading ? (
        <Skeleton className="h-48" />
      ) : q.error ? (
        <Empty icon={<PlugIcon />} title="Couldn't load the services">
          {q.error.message}
        </Empty>
      ) : q.data?.length ? (
        <div className="flex flex-col gap-4">
          {q.data.map((s) => (
            <ServiceCard key={s.id} s={s} />
          ))}
        </div>
      ) : (
        <Empty icon={<PlugIcon />} title="No services yet" />
      )}
    </>
  );
}
