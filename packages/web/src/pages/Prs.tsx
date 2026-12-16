import { ExternalLinkIcon, GitPullRequestIcon } from "lucide-react";
import { useId, useState } from "react";
import { HoldBadge, HoldBanner } from "@/components/HoldBanner";
import { Checks } from "@/components/Settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { WatchOnlyBanner } from "@/components/WatchOnlyBanner";
import { api, type HeldView, R, useAction, useApi, type WatchOnly } from "@/lib/api";
import { href } from "@/lib/router";
import { agoText, cn, when } from "@/lib/utils";

export type Pr = {
  id: string;
  number: number;
  kind: "ours" | "review";
  repo: string | null;
  /** The repo's home page on its git host; null when Radar can't tell. */
  repo_url: string | null;
  ticket: string | null;
  title: string;
  url: string;
  shepherd: boolean;
  /** What starts a round on it; null: the prShepherdOn setting. */
  shepherd_on: Trigger[] | null;
  waiting: string;
  to_fix: number;
  unworked: number;
  draft: boolean | null;
  author: string | null;
  read_at: number | null;
  stage: Stage;
  /** The git host would merge it now; a review thread may still be open. */
  can_merge: boolean;
  /** Failing checks its base doesn't require. Absent from a server older than this page. */
  optional_failing?: string[];
  review_requested: boolean;
  /** Settled, waiting only on people's re-review or on the merge queue. Absent from a server older than this page. */
  awaits?: "rereview" | "merge-queue" | null;
  /** Reviewers whose requested changes are all addressed, and whether their review is requested again. */
  rereview?: { reviewer: string; requested: boolean }[];
  /** The hold on the stream its work is in (src/prs/hold.ts); stops: held with --all, so its rounds wait. */
  hold: (HeldView & { stream: string; stops: boolean; line: string }) | null;
};
/** How old the list is: Radar's last read of the git hosts, and why the latest try failed, if it did. */
type LastRead = { at: number | null; failed: { at: number; why: string } | null; every: number; off: boolean };
type Trigger = "reviews" | "checks" | "conflicts";
type Config = { prShepherd: "on" | "off"; prShepherdOn?: Trigger[] };
const TRIGGERS = {
  key: "shepherd_on",
  label: "What starts a round",
  choices: [
    { value: "reviews", label: "Reviews", detail: "" },
    { value: "checks", label: "Checks", detail: "" },
    { value: "conflicts", label: "Conflicts", detail: "" },
  ],
};

/** Where a PR stands, as the server works it out from Radar's last read (prStage in src/prs/prs.ts), in its order. */
type Stage = "ready" | "approved_blocked" | "feedback" | "needs_review" | "other";
const STAGES: { id: Stage; label: string; why: string; badge: "signal" | "warning" | "secondary" | "outline" }[] = [
  { id: "ready", label: "Ready to merge", why: "Approved, every required check passed, no conflict, nothing open", badge: "signal" },
  {
    id: "approved_blocked",
    label: "Approved, blocked",
    why: "Approved, but a required check is failing, it needs a rebase, or a branch rule blocks it",
    badge: "warning",
  },
  { id: "feedback", label: "Feedback", why: "Changes requested, or a review thread (a bot's too) not resolved", badge: "warning" },
  {
    id: "needs_review",
    label: "Needs review",
    why: "Required checks passed, no conflict, nothing open, and no approval yet: it needs a reviewer",
    badge: "secondary",
  },
  {
    id: "other",
    label: "Everything else",
    why: "Failing or conflicting with no approval, drafts, and checks still running",
    badge: "outline",
  },
];
const ORDER = new Map(STAGES.map((s, i) => [s.id, i]));
const SHEPHERD = [
  ["all", "Shepherded and watched"],
  ["on", "Shepherded"],
  ["off", "Only watched"],
] as const;

/** Every open PR Radar follows, with a switch for whether it spends workers on each. */
export function Prs() {
  const uid = useId();
  const prs = useApi<Pr[]>(R("prs"));
  const cfg = useApi<Config>(R("config", "config"));
  const read = useApi<LastRead>("/api/prs/read");
  const dflt = useApi<WatchOnly & { on: boolean }>("/api/prs/default");
  const [stage, setStage] = useState<Stage | "all" | "mine" | "can">("all");
  const [shepherd, setShepherd] = useState<(typeof SHEPHERD)[number][0]>("all");
  const [repo, setRepo] = useState("");
  const one = useAction(
    (v: { id: string; on: boolean }) => api(R("pr", v.id), { method: "PATCH", body: { shepherd: v.on } }),
    (_r, v) => `${v.id}: shepherding ${v.on ? "on" : "off"}`,
  );
  const triggers = useAction(
    (v: { id: string; on: string[] | null }) => api(R("pr", v.id), { method: "PATCH", body: { shepherd_on: v.on ?? [] } }),
    (_r, v) => `${v.id}: rounds start on ${v.on ? v.on.join(", ") : "the default kinds"}`,
  );
  const bulk = useAction((v: { on: boolean }) =>
    api(`/api/prs/shepherd`, { method: "POST", body: { on: v.on, ...(repo ? { repo } : {}) } }),
  );
  const defaults = useAction(
    (on: boolean) => api(R("config", "config"), { method: "PATCH", body: { prShepherd: on ? "on" : "off" } }),
    (_r, on) =>
      on
        ? "PRs opened from now on will be shepherded"
        : "PRs opened from now on will only be watched; the ones listed keep their own switch",
  );

  const all = prs.data ?? [];
  const repos = [...new Set(all.map((p) => p.repo).filter((r): r is string => !!r))].sort();
  const scope = repo ? all.filter((p) => p.repo === repo) : all;
  const on = scope.filter((p) => p.shepherd).length;
  // The tabs count what the repo and shepherd filters leave; the list is one tab of that, or all of it by stage.
  const pool = scope.filter((p) => shepherd === "all" || p.shepherd === (shepherd === "on"));
  const count = (s: Stage) => pool.filter((p) => p.stage === s).length;
  const mine = pool.filter((p) => p.review_requested);
  const can = pool.filter((p) => p.can_merge);
  const tab = { all: pool, mine, can };
  const shown = [...(stage in tab ? tab[stage as keyof typeof tab] : pool.filter((p) => p.stage === stage))].sort(
    (a, b) => (ORDER.get(a.stage) ?? 9) - (ORDER.get(b.stage) ?? 9),
  );
  // Each held stream with PRs here, once: its banner heads the list.
  const holds = [...new Map(scope.flatMap((p) => (p.hold ? [[p.hold.stream, p.hold] as const] : []))).values()];
  const tabs: { id: Stage | "all" | "mine" | "can"; label: string; why: string; n: number }[] = [
    { id: "all", label: "All", why: "Every open PR, by where it stands", n: pool.length },
    { id: "mine", label: "Your review", why: "Asking for your review now, by name (it goes once you review)", n: mine.length },
    {
      id: "can",
      label: "Can merge",
      why: "Your git host would merge it now: approved, every required check passed, no conflict. A review thread may still be open",
      n: can.length,
    },
    ...STAGES.map((s) => ({ id: s.id, label: s.label, why: s.why, n: count(s.id) })),
  ];

  return (
    <>
      <PageHeader
        title="Pull requests"
        sub="Every open PR Radar follows. Shepherded ones get a worker whenever they need work (a failing check, a conflict, a review thread), or a drafted review when yours is requested. Switch one off and Radar only watches it: nothing is spent on it, nothing about it is news, and a round already queued goes back to the backlog."
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.isPending || on === scope.length}
            onClick={() => bulk.mutate({ on: true })}
            title="Shepherd every PR listed. PRs opened later follow “Shepherd PRs opened from now on”."
          >
            All listed on{repo ? ` in ${repo}` : ""}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.isPending || on === 0}
            onClick={() => bulk.mutate({ on: false })}
            title="Only watch every PR listed, so you can switch on the ones you want. PRs opened later follow “Shepherd PRs opened from now on”."
          >
            All listed off{repo ? ` in ${repo}` : ""}
          </Button>
        </div>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-card p-0.5" role="tablist" aria-label="Where PRs stand">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === stage}
              title={t.why}
              onClick={() => setStage(t.id)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm text-muted-foreground hover:text-foreground",
                t.id === stage && "bg-background text-heading shadow-xs",
              )}
            >
              {t.label}
              <span className={cn("font-mono text-xs tabular-nums", !t.n && "opacity-50")}>{t.n}</span>
            </button>
          ))}
        </div>
        <select
          className="h-8 rounded-md border bg-card px-2 text-sm"
          value={shepherd}
          onChange={(e) => setShepherd(e.target.value as (typeof SHEPHERD)[number][0])}
          aria-label="Shepherding"
        >
          {SHEPHERD.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {repos.length > 1 ? (
          <select
            className="h-8 rounded-md border bg-card px-2 text-sm"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            aria-label="Repo"
          >
            <option value="">Every repo</option>
            {repos.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        ) : null}
        <span className="text-sm text-muted-foreground">
          {on} of {scope.length} shepherded
        </span>
        <label htmlFor={`${uid}-shepherd`} className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
          <Switch
            id={`${uid}-shepherd`}
            checked={cfg.data?.prShepherd !== "off"}
            disabled={!cfg.data || defaults.isPending}
            onCheckedChange={(v) => defaults.mutate(v)}
            aria-label="Shepherd PRs opened from now on"
          />
          Shepherd PRs opened from now on
        </label>
      </div>

      {read.data ? <ReadLine r={read.data} /> : null}

      {dflt.data && !dflt.data.on ? <WatchOnlyBanner w={dflt.data} className="mb-4" /> : null}

      {holds.length ? (
        <div className="mb-4 flex flex-col gap-2">
          {holds.map((h) => (
            <HoldBanner key={h.stream} name={h.stream} held={h} link />
          ))}
        </div>
      ) : null}

      {prs.isLoading ? (
        <Skeleton className="h-60" />
      ) : shown.length ? (
        <div className="rounded-lg border bg-card">
          <Table>
            <THead>
              <TR>
                <TH className="w-16 pl-4">Shepherd</TH>
                <TH>PR</TH>
                <TH>Waiting on</TH>
                <TH>Ticket</TH>
                <TH className="pr-4 text-right">Read</TH>
              </TR>
            </THead>
            <TBody>
              {shown.map((p) => (
                <TR key={p.id} className={cn(!p.shepherd && "text-muted-foreground")}>
                  <TD className="pl-4 align-middle">
                    <Switch
                      checked={p.shepherd}
                      disabled={one.isPending && one.variables?.id === p.id}
                      onCheckedChange={(v) => one.mutate({ id: p.id, on: v })}
                      aria-label={`Shepherd ${p.id}`}
                    />
                  </TD>
                  <TD className="min-w-0 max-w-[22rem] xl:max-w-[32rem]">
                    <div className="flex items-baseline gap-2">
                      <RepoBadge p={p} />
                      <a
                        href={p.url || undefined}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 font-mono text-xs text-muted-foreground hover:text-foreground"
                      >
                        #{p.number}
                        <ExternalLinkIcon className="ml-0.5 inline size-3" />
                      </a>
                      <span className={cn("truncate", p.shepherd && "text-heading")}>{p.title}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {stage === "all" || stage === "mine" || stage === "can" ? <StageBadge stage={p.stage} /> : null}
                      {p.can_merge && p.stage !== "ready" ? (
                        <Badge
                          variant="signal"
                          title="Your git host would merge it now: approved, every required check passed. A review thread is still open"
                        >
                          can merge
                        </Badge>
                      ) : null}
                      {p.optional_failing?.length ? (
                        <Badge variant="outline" title={`Failing, and not required to merge: ${p.optional_failing.join(", ")}`}>
                          {p.optional_failing.length} optional failing
                        </Badge>
                      ) : null}
                      {p.review_requested ? (
                        <Badge variant="signal">your review{p.author ? ` · ${p.author}` : ""}</Badge>
                      ) : p.kind === "review" && p.author ? (
                        <Badge variant="outline">{p.author}'s PR</Badge>
                      ) : null}
                      {p.draft ? <Badge variant="outline">draft</Badge> : null}
                      {p.awaits === "merge-queue" ? (
                        <Badge variant="signal" title="In its base's merge queue: no round touches it">
                          in merge queue
                        </Badge>
                      ) : p.rereview?.length ? (
                        <Badge
                          variant="outline"
                          title={`Every change they requested is addressed. ${p.rereview.map((r) => `${r.reviewer}: ${r.requested ? "review re-requested" : "not re-requested yet"}`).join("; ")}`}
                        >
                          awaiting re-review · {p.rereview.map((r) => r.reviewer).join(", ")}
                        </Badge>
                      ) : null}
                      {p.hold ? (
                        <HoldBadge
                          held={p.hold}
                          stops={p.hold.stops}
                          title={`${p.hold.stream === "general" ? "General" : `Stream ${p.hold.stream}`} is held${p.hold.stops ? ": this PR's rounds wait" : ""}`}
                        />
                      ) : null}
                    </div>
                    {p.kind === "ours" && p.shepherd ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>Rounds on</span>
                        <Checks
                          s={{ ...TRIGGERS, key: `${p.id}-on` }}
                          value={p.shepherd_on ?? cfg.data?.prShepherdOn ?? ["reviews", "checks", "conflicts"]}
                          busy={triggers.isPending && triggers.variables?.id === p.id}
                          save={(on) => triggers.mutate({ id: p.id, on })}
                        />
                        {p.shepherd_on ? (
                          <button
                            type="button"
                            className="underline-offset-2 hover:text-foreground hover:underline"
                            onClick={() => triggers.mutate({ id: p.id, on: null })}
                          >
                            use the default
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </TD>
                  <TD className={cn("min-w-[9rem] text-sm", p.to_fix > 0 && p.shepherd && "text-warning")}>
                    {p.hold?.stops ? (
                      <span className="mb-0.5 block font-medium text-warning">
                        Held: {p.hold.stream === "general" ? "General" : `stream ${p.hold.stream}`}{" "}
                        {p.hold.until ? `until ${when(p.hold.until)}` : "until resumed"}
                      </span>
                    ) : null}
                    {p.hold?.stops && p.waiting.startsWith(`${p.hold.line} · `) ? p.waiting.slice(p.hold.line.length + 3) : p.waiting}
                    {p.unworked > 0 && p.to_fix > 0 ? (
                      <span className="block text-xs text-muted-foreground">and {p.unworked} left to you (no rounds on it)</span>
                    ) : null}
                  </TD>
                  <TD className="font-mono text-xs whitespace-nowrap">
                    {p.ticket ? <a href={href("ticket", p.ticket)}>{p.ticket}</a> : <span className="text-muted-foreground">none</span>}
                  </TD>
                  <TD
                    className="pr-4 text-right text-xs text-muted-foreground whitespace-nowrap"
                    title={p.read_at ? `Read from the git host ${when(p.read_at)}` : undefined}
                  >
                    {p.read_at ? agoText(p.read_at) : "not yet"}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      ) : (
        <Empty
          icon={<GitPullRequestIcon />}
          title={
            !all.length
              ? "No open PRs"
              : stage === "all"
                ? "None match"
                : stage === "mine"
                  ? "Nothing waiting on your review"
                  : stage === "can"
                    ? "Nothing can merge yet"
                    : `None in ${STAGES.find((s) => s.id === stage)?.label}`
          }
        >
          {all.length
            ? null
            : "Radar follows PRs from its own branches, ones you hand it (radar pr adopt), and ones where your review is requested."}
        </Empty>
      )}
    </>
  );
}

/** The repo's name in Radar (owner/name for one it has no checkout of), linked to its home page on the git host. */
function RepoBadge({ p }: { p: Pr }) {
  const name = p.repo ?? p.id.replace(/#\d+$/, "");
  const badge = (
    <Badge variant="signal" className="max-w-40">
      <span className="truncate">{name}</span>
    </Badge>
  );
  return p.repo_url ? (
    <a href={p.repo_url} target="_blank" rel="noreferrer" title={p.repo_url} className="shrink-0 no-underline hover:opacity-80">
      {badge}
    </a>
  ) : (
    badge
  );
}

/** When Radar last read the git hosts; a warning once reads fail or stop, since every row is then at least that old. */
function ReadLine({ r }: { r: LastRead }) {
  const late = !r.off && r.at !== null && Date.now() - r.at > Math.max(5 * r.every, 5 * 60_000);
  return (
    <p className={cn("mb-4 text-sm text-muted-foreground", (late || r.failed) && "text-warning")}>
      {r.at ? `Last read from your git host: ${when(r.at)} (${agoText(r.at)}).` : "Not read from your git host yet."}
      {r.failed
        ? ` The latest try, ${agoText(r.failed.at)}, failed: ${r.failed.why}`
        : r.off
          ? " Reading is off (prWatch)."
          : late
            ? " Reads have stopped: is the conductor running?"
            : ""}
    </p>
  );
}

function StageBadge({ stage }: { stage: Stage }) {
  const s = STAGES.find((x) => x.id === stage) ?? (STAGES.at(-1) as (typeof STAGES)[number]);
  return (
    <Badge variant={s.badge} title={s.why}>
      {s.label}
    </Badge>
  );
}
