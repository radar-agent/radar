// Home (#/): the whole system at a glance, from /api/home (src/ui/home.ts). What waits on you comes first; anything
// broken next; then Radar itself, each workstream, who's working where, PRs that need you, machines and the day's
// usage. Each item is a line or two that opens the page with all its detail; healthy, unremarkable things take a
// muted line or nothing. Beside it (below it on a narrow screen), the Radar panel: talk to Radar from here.
import {
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  FlagIcon,
  GitPullRequestIcon,
  InboxIcon,
  PauseIcon,
  TargetIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { HoldBanner } from "@/components/HoldBanner";
import { RadarPanel, STATE_LABEL, StateDot, useLead } from "@/components/RadarPanel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { Tip } from "@/components/ui/tooltip";
import { WatchOnlyBanner } from "@/components/WatchOnlyBanner";
import { WorkerSidePanel } from "@/components/WorkerPanel";
import type { Broken, HomeStream, HomeSummary, Lead } from "@/lib/api";
import { api, useAction, useApi } from "@/lib/api";
import { fmtTokens, shortRoute, since, toneVar } from "@/lib/graph";
import { href } from "@/lib/router";
import { cn, plural, when } from "@/lib/utils";

const dur = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

/** A section: a small heading with its count and a link to its page, then its rows. */
function Section({
  title,
  to,
  count,
  action,
  children,
  className,
}: {
  title: string;
  to?: string;
  count?: ReactNode;
  /** A control at the header's end, in place of the link to the page. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0", className)}>
      <div className="mb-1.5 flex items-baseline gap-2 px-1">
        <h2 className="font-mono text-[0.7rem] tracking-wider text-muted-foreground uppercase">{title}</h2>
        {count !== undefined ? <span className="font-mono text-[0.7rem] text-muted-foreground">{count}</span> : null}
        {action ? <div className="ml-auto">{action}</div> : null}
        {to && !action ? (
          <a href={to} className="ml-auto flex items-center gap-1 text-[0.72rem] text-muted-foreground no-underline hover:text-foreground">
            All <ArrowRightIcon className="size-3" />
          </a>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">{children}</div>
    </section>
  );
}

/** One item: a link to its page, highlighted on hover and focus, with its exact values in a tooltip. With `onOpen`, a
 *  plain click opens it in place (a worker's panel) and the link still works for a new tab. */
function Row({
  to,
  tip,
  children,
  className,
  onOpen,
}: {
  to: string;
  tip?: ReactNode;
  children: ReactNode;
  className?: string;
  onOpen?: () => void;
}) {
  const a = (
    <a
      href={to}
      onClick={
        onOpen
          ? (e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              onOpen();
            }
          : undefined
      }
      className={cn(
        "block border-b px-3 py-2.5 text-foreground no-underline transition-colors last:border-b-0 hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        className,
      )}
    >
      {children}
    </a>
  );
  return tip ? <Tip label={<span className="whitespace-pre-line">{tip}</span>}>{a}</Tip> : a;
}

function NeedsYou({ h }: { h: HomeSummary }) {
  const i = h.inbox;
  if (!i.count)
    return (
      <Row to="#/inbox" className="rounded-xl border bg-card text-sm text-muted-foreground">
        <span className="flex items-center gap-2">
          <InboxIcon className="size-4" />
          Nothing waits on you.
        </span>
      </Row>
    );
  const kinds = Object.entries(i.byKind)
    .map(([k, n]) => `${n} ${k}${n === 1 ? "" : "s"}`)
    .join(", ");
  return (
    <Section title="Waiting on you" to="#/inbox" count={i.count}>
      {i.top ? (
        <Row
          to={`#/inbox?item=${encodeURIComponent(`${i.top.kind}:${i.top.id}`)}`}
          tip={`${i.top.label}\nWaiting since ${when(i.top.since)}\n${i.count} in your inbox: ${kinds}`}
        >
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary font-mono text-xs text-primary-foreground">
              {i.count}
            </span>
            <div className="min-w-0 flex-1">
              <div className="line-clamp-2 text-[0.95rem] text-heading">{i.top.title}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {i.top.label} · waiting {since(i.top.since)}
                {i.count > 1 ? ` · and ${i.count - 1} more` : ""}
              </div>
            </div>
            <ArrowRightIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />
          </div>
        </Row>
      ) : null}
    </Section>
  );
}

/** An acknowledged break, as the page hides it until the server agrees: the invariant and the break's time, so a new
 *  break of the same rule (a later `at`) still shows. */
const ackKey = (b: Broken) => `${b.invariant}@${b.at}`;

/** What's broken. An invariant's row has Acknowledge (src/invariants/acks.ts): you've seen it, so it goes until it breaks
 *  again. Holds and caps have none: they clear themselves. */
function BrokenList({ items, onAck, acking }: { items: Broken[]; onAck: (b: Broken[]) => void; acking: boolean }) {
  const invariants = items.filter((b) => b.kind === "invariant" && b.invariant);
  return (
    <Section
      title="Broken"
      count={items.length}
      action={
        invariants.length > 1 ? (
          <Tip label="You've seen these: each goes from Home until it breaks again. The Activity page and radar eval invariants keep every break.">
            <Button
              variant="ghost"
              size="xs"
              className="h-6 text-muted-foreground hover:text-foreground"
              disabled={acking}
              onClick={() => onAck(invariants)}
            >
              <CheckIcon className="size-3" /> Acknowledge all
            </Button>
          </Tip>
        ) : undefined
      }
    >
      {items.map((b, n) => {
        const tip = `${b.text}\nSince ${when(b.at)}${b.until ? `\nUntil ${when(b.until)}` : ""}`;
        const line = (
          <div className="flex items-start gap-2 text-sm">
            {b.kind === "invariant" ? (
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            ) : (
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
            )}
            <span className="line-clamp-2 min-w-0">{b.text}</span>
          </div>
        );
        if (b.kind !== "invariant" || !b.invariant)
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: broken items have no id and two of a kind can share a link; the rows hold no state
            <Row key={`${b.kind}-${n}`} to={b.href} tip={tip}>
              {line}
            </Row>
          );
        // One item per invariant, so its name is its key. The button sits beside the row's link, not in it, so the
        // link still opens Activity.
        return (
          <div key={`invariant-${b.invariant}`} className="relative border-b last:border-b-0">
            <Row to={b.href} tip={tip} className="border-b-0 pr-12">
              {line}
            </Row>
            <Tip label="Acknowledge: you've seen it, so it goes from Home until it breaks again">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Acknowledge ${b.invariant}`}
                className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
                disabled={acking}
                onClick={() => onAck([b])}
              >
                <CheckIcon />
              </Button>
            </Tip>
          </div>
        );
      })}
    </Section>
  );
}

/** Radar itself: working or idle, what it's doing now, what it last said. Opens the panel. */
function RadarLine({ lead }: { lead: Lead | undefined }) {
  if (!lead) return <Skeleton className="h-14 rounded-xl" />;
  const s = lead.status;
  const doing = s.state === "working" && lead.last.step ? lead.last.step : null;
  return (
    <Section title="Radar">
      <Row to="#radar-panel" tip={`${s.says}${lead.last.at ? `\nLast said at ${when(lead.last.at)}` : ""}`}>
        <div className="flex items-start gap-2.5">
          <StateDot state={s.state} className="mt-1.5" />
          <div className="min-w-0 flex-1 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-heading">{STATE_LABEL[s.state]}</span>
              {doing ? <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{doing}</span> : null}
              {s.queued ? <span className="text-xs text-muted-foreground">{plural(s.queued, "message")} queued for it</span> : null}
            </div>
            {lead.last.said ? (
              <div className="mt-0.5 line-clamp-2 text-muted-foreground">
                “{lead.last.said.replace(/[*_`#]/g, "").replace(/\s+/g, " ")}”
              </div>
            ) : null}
          </div>
        </div>
      </Row>
    </Section>
  );
}

const SEGMENTS: { key: keyof HomeStream; tone: "done" | "working" | "waiting" | "queued" | "failed" }[] = [
  { key: "done", tone: "done" },
  { key: "running", tone: "working" },
  { key: "waiting", tone: "waiting" },
  { key: "failed", tone: "failed" },
  { key: "queued", tone: "queued" },
];

function StreamRow({ s, now }: { s: HomeStream; now: number }) {
  const live = s.total - s.cancelled;
  const tip = [
    `${s.done} done, ${s.running} running, ${s.ready} ready, ${s.waiting} waiting on you, ${s.failed} failed, ${s.queued} queued, of ${live}${s.cancelled ? ` (${s.cancelled} cancelled)` : ""}`,
    s.goal ? `Goal: ${s.goal}` : "",
    s.milestone ? `Milestone: ${s.milestone}${s.done_when ? ` (done when ${s.done_when})` : ""}` : "",
    s.held ? `Held since ${when(s.held.since)}${s.held.until ? ` until ${when(s.held.until)}` : ""}: ${s.held.why}` : "",
    s.starved ? "Starved: nothing of its own ready or running" : "",
    `Autonomy ${s.autonomy.level} (${s.autonomy.name}), ceiling ${s.autonomy.ceiling}${s.autonomy.pinned ? ", pinned by you" : ""}`,
    s.news ? `${s.news.text} (${since(s.news.at, now)} ago)` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <Row to={href("streams", s.name)} tip={tip}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-heading">{s.name === "general" ? "General" : s.name}</span>
        {s.held ? (
          <span
            className={cn(
              "flex items-center gap-1 rounded border px-1.5 font-mono text-[0.62rem] tracking-wider",
              s.overdue ? "border-destructive/50 text-destructive" : "border-warning/60 text-warning",
            )}
          >
            <PauseIcon className="size-2.5" />
            HELD
          </span>
        ) : null}
        {s.starved ? (
          <span className="rounded border border-warning/60 px-1.5 font-mono text-[0.62rem] tracking-wider text-warning">STARVED</span>
        ) : null}
        {s.autonomy.level < 2 ? (
          <span className="rounded border px-1.5 font-mono text-[0.62rem] tracking-wider text-muted-foreground">
            {s.autonomy.name.toUpperCase()}
          </span>
        ) : null}
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          {s.running ? (
            <>
              <span className="text-heading">{s.running}</span> running
            </>
          ) : null}
          {s.running && s.ready ? " · " : ""}
          {s.ready ? (
            <>
              <span className="text-heading">{s.ready}</span> ready
            </>
          ) : null}
          {!s.running && !s.ready ? "idle" : ""}
        </span>
      </div>
      {s.held ? (
        <div className={cn("mt-0.5 flex min-w-0 items-center gap-1.5 text-xs", s.overdue ? "text-destructive" : "text-warning")}>
          <PauseIcon className="size-3 shrink-0" />
          <span className="truncate">
            {s.held.why || "held"}
            {s.held.until ? ` · until ${when(s.held.until)}` : ""}
          </span>
        </div>
      ) : null}
      {s.goal || s.milestone ? (
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {s.milestone ? <FlagIcon className="size-3 shrink-0" /> : <TargetIcon className="size-3 shrink-0" />}
          <span className="truncate">{s.milestone || s.goal}</span>
        </div>
      ) : null}
      {live > 0 ? (
        <div className="mt-2 flex items-center gap-2">
          <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${s.done} of ${live} done`}>
            {SEGMENTS.map((g) =>
              (s[g.key] as number) > 0 ? (
                <span key={g.key} style={{ width: `${((s[g.key] as number) / live) * 100}%`, background: toneVar(g.tone) }} />
              ) : null,
            )}
          </div>
          <span className="shrink-0 font-mono text-[0.68rem] text-muted-foreground">
            {s.done}/{live}
          </span>
        </div>
      ) : null}
    </Row>
  );
}

/** Who's working where: how many workers run, on which machines, and the longest-running few. A click opens the
 *  worker's panel (what it runs on, where, its live stream, and a box to tell it something); each workstream's page has
 *  the whole network. */
function Workers({ workers, now }: { workers: HomeSummary["workers"]; now: number }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!workers.running) return null;
  const where = workers.byMachine.map((m) => `${m.machine} ${m.running}`).join(" · ");
  return (
    <Section title="Workers" to="#/board" count={`${workers.running} of ${workers.max} · ${where}`}>
      {workers.list.slice(0, 5).map((w) => (
        <Row
          key={w.ticket}
          to={href("ticket", w.ticket)}
          onOpen={() => setOpen(w.ticket)}
          tip={`${w.ticket} · ${w.title}\n${w.role} on ${w.route ?? "?"}\nOn ${w.machine}${w.stream ? `, in ${w.stream}` : ""}\nStarted ${when(w.started)}`}
        >
          <div className="flex items-center gap-2.5">
            <span className="size-2 shrink-0 animate-pulse rounded-full" style={{ background: toneVar("working") }} />
            <span className="min-w-0 flex-1 truncate text-sm text-heading">{w.title}</span>
            <span className="hidden max-w-[12rem] shrink-0 truncate font-mono text-[0.68rem] text-muted-foreground sm:inline">
              {w.role} · {shortRoute(w.route)}
            </span>
            <span className="shrink-0 font-mono text-[0.68rem] text-muted-foreground">{w.machine}</span>
            <span className="w-12 shrink-0 text-right font-mono text-xs text-heading">{since(w.started, now)}</span>
          </div>
        </Row>
      ))}
      {workers.list.length > 5 ? (
        <Row to="#/board" className="text-xs text-muted-foreground">
          and {workers.list.length - 5} more
        </Row>
      ) : null}
      <WorkerSidePanel ticket={open} onClose={() => setOpen(null)} />
    </Section>
  );
}

/** Machines: how many are online, and every machine offline, straining (its vitals) or with a repo's setup failing. */
function Machines({ m, now }: { m: HomeSummary["machines"]; now: number }) {
  const trouble = m.offline.length + m.unhealthy.length + m.strained.length;
  return (
    <Section
      title="Machines"
      to="#/machines"
      count={`${m.online} of ${m.total - m.off.length} online${m.off.length ? ` · ${m.off.length} off` : ""}`}
    >
      {!trouble ? (
        <Row
          to="#/machines"
          className="text-sm text-muted-foreground"
          tip={`${m.total} machines: ${m.online} online${m.off.length ? `; switched off: ${m.off.join(", ")}` : ""}`}
        >
          All online.
        </Row>
      ) : null}
      {m.offline.map((x) => (
        <Row key={x.name} to="#/machines" tip={`${x.name}: last heard from ${x.lastSeen ? when(x.lastSeen) : "never"}`}>
          <div className="flex items-center gap-2 text-sm">
            <span className="size-2 rounded-full bg-destructive" />
            <span className="text-heading">{x.name}</span>
            <span className="text-muted-foreground">offline{x.lastSeen ? `, last seen ${since(x.lastSeen, now)} ago` : ""}</span>
          </div>
        </Row>
      ))}
      {m.strained.map((x) => (
        <Row key={`v/${x.machine}`} to="#/machines" tip={`${x.machine} needs a look:\n${x.alerts.join("\n")}`}>
          <div className="flex items-center gap-2 text-sm">
            <TriangleAlertIcon className="size-3.5 text-warning" />
            <span className="text-heading">{x.machine}</span>
            <span className="truncate text-muted-foreground">{x.alerts.join(" · ")}</span>
          </div>
        </Row>
      ))}
      {m.unhealthy.map((x) => (
        <Row
          key={`${x.machine}/${x.repo}`}
          to="#/machines"
          tip={`${x.repo}'s ${x.step} step failed on ${x.machine}; tried again after ${when(x.until)}`}
        >
          <div className="flex items-center gap-2 text-sm">
            <TriangleAlertIcon className="size-3.5 text-warning" />
            <span className="text-heading">{x.machine}</span>
            <span className="truncate text-muted-foreground">
              {x.repo}'s {x.step} step is failing
            </span>
          </div>
        </Row>
      ))}
    </Section>
  );
}

function Prs({ p }: { p: HomeSummary["prs"] }) {
  if (!p.yours.length) return null;
  return (
    <Section title="Pull requests that need you" to="#/prs" count={p.yours.length}>
      {p.yours.slice(0, 5).map((x) => (
        <Row key={x.key} to={x.ticket ? href("ticket", x.ticket) : "#/prs"} tip={`${x.key} · ${x.title}\n${x.why}\n${x.url}`}>
          <div className="flex items-start gap-2.5">
            <GitPullRequestIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-heading">{x.title}</div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                <span className="font-mono">{x.key}</span> · {x.why}
              </div>
            </div>
          </div>
        </Row>
      ))}
      {p.yours.length > 5 ? (
        <Row to="#/prs" className="text-xs text-muted-foreground">
          and {p.yours.length - 5} more
        </Row>
      ) : null}
    </Section>
  );
}

/** One quiet line: today's tokens and time against the week. */
function UsageLine({ u }: { u: HomeSummary["usage"] }) {
  const share = u.week.tokens ? Math.round((u.today.tokens / u.week.tokens) * 100) : 0;
  return (
    <Tip
      label={
        <span className="whitespace-pre-line">{`Today: ${u.today.tokens.toLocaleString()} tokens in ${u.today.requests.toLocaleString()} requests, ${dur(u.today.activeMs)} of agent time\nThe last 7 days: ${u.week.tokens.toLocaleString()} tokens in ${u.week.requests.toLocaleString()} requests, ${dur(u.week.activeMs)}`}</span>
      }
    >
      <a
        href="#/insights?since=today"
        className="flex flex-wrap items-center gap-x-1.5 rounded-lg px-1 py-1 font-mono text-xs text-muted-foreground no-underline hover:bg-accent/50 hover:text-foreground"
      >
        <span>Today</span>
        <span className="text-heading">{fmtTokens(u.today.tokens)}</span>
        <span>tokens ·</span>
        <span className="text-heading">{dur(u.today.activeMs)}</span>
        <span>agent time</span>
        <span className="opacity-60">/</span>
        <span>
          week {fmtTokens(u.week.tokens)} · {dur(u.week.activeMs)}
        </span>
        {u.week.tokens ? <span className="opacity-70">({share}%)</span> : null}
        <ArrowRightIcon className="size-3" />
      </a>
    </Tip>
  );
}

export function Home() {
  const q = useApi<HomeSummary>("/api/home");
  const lead = useLead();
  const h = q.data;
  const now = Date.now();
  // Acknowledged breaks leave at once; the next read of /api/home agrees, or an error brings them back.
  const [acked, setAcked] = useState<Set<string>>(new Set());
  const ack = useAction(
    async (bs: Broken[]) => {
      for (const b of bs) await api("/api/invariants/ack", { method: "POST", body: { invariant: b.invariant, through: b.at } });
      return bs.length;
    },
    (n) => (n === 1 ? "Acknowledged: it shows again if it breaks again" : `Acknowledged ${n}: each shows again if it breaks again`),
  );
  const acknowledge = (bs: Broken[]) => {
    const keys = bs.map(ackKey);
    setAcked((s) => new Set([...s, ...keys]));
    ack.mutate(bs, {
      onError: () =>
        setAcked((s) => {
          const n = new Set(s);
          for (const k of keys) n.delete(k);
          return n;
        }),
    });
  };
  const broken = h ? h.broken.filter((b) => !(b.kind === "invariant" && acked.has(ackKey(b)))) : [];
  const sub = h
    ? [
        h.inbox.count ? `${plural(h.inbox.count, "thing")} waiting on you` : "nothing waiting on you",
        broken.length ? `${broken.length} broken` : "",
        `${plural(h.workers.running, "worker")} running`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(360px,420px)]">
      <div className="flex min-w-0 flex-col gap-5">
        <div>
          <h1 className="text-2xl">Home</h1>
          <p className="mt-1 text-sm text-muted-foreground">{sub || " "}</p>
        </div>
        {!h ? (
          <Skeleton className="h-[60vh] rounded-xl" />
        ) : (
          <>
            {h.streams.map((s) => (s.held ? <HoldBanner key={s.name} name={s.name} held={s.held} overdue={s.overdue} link /> : null))}
            <NeedsYou h={h} />
            {broken.length ? <BrokenList items={broken} onAck={acknowledge} acking={ack.isPending} /> : null}
            <RadarLine lead={lead.data} />
            {h.streams.length ? (
              <Section title="Workstreams" to="#/streams" count={h.streams.length}>
                {h.streams.map((s) => (
                  <StreamRow key={s.name} s={s} now={now} />
                ))}
              </Section>
            ) : null}
            <Workers workers={h.workers} now={now} />
            {h.prs.watchOnly ? <WatchOnlyBanner w={h.prs.watchOnly} link /> : null}
            <Prs p={h.prs} />
            <Machines m={h.machines} now={now} />
            <div className="flex flex-col gap-0.5">
              {!h.prs.yours.length && h.prs.open ? (
                <a
                  href="#/prs"
                  className="rounded-lg px-1 py-1 font-mono text-xs text-muted-foreground no-underline hover:bg-accent/50 hover:text-foreground"
                >
                  {plural(h.prs.open, "open PR")}, none need you{h.prs.fixing ? ` · Radar is fixing ${h.prs.fixing}` : ""} →
                </a>
              ) : null}
              <UsageLine u={h.usage} />
            </div>
          </>
        )}
      </div>
      <div id="radar-panel" className="min-w-0 scroll-mt-6">
        <RadarPanel className="h-[600px] xl:sticky xl:top-8 xl:h-[calc(100vh-4rem)]" />
      </div>
    </div>
  );
}
