import { ExternalLinkIcon, GitPullRequestIcon } from "lucide-react";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, R, useAction, useApi } from "@/lib/api";
import { href } from "@/lib/router";
import { ago, cn } from "@/lib/utils";

export type Pr = {
  id: string;
  number: number;
  kind: "ours" | "review";
  repo: string | null;
  ticket: string | null;
  title: string;
  url: string;
  shepherd: boolean;
  waiting: string;
  to_fix: number;
  draft: boolean | null;
  author: string | null;
  read_at: number | null;
};
type Config = { prShepherd: "on" | "off" };

const FILTERS = [
  ["all", "All"],
  ["on", "Shepherded"],
  ["off", "Only watched"],
  ["work", "Need work"],
] as const;

/** Every open PR Radar follows, with a switch for whether it spends workers on each. */
export function Prs() {
  const uid = useId();
  const prs = useApi<Pr[]>(R("prs"));
  const cfg = useApi<Config>(R("config", "config"));
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [repo, setRepo] = useState("");
  const one = useAction(
    (v: { id: string; on: boolean }) => api(R("pr", v.id), { method: "PATCH", body: { shepherd: v.on } }),
    (_r, v) => `${v.id}: shepherding ${v.on ? "on" : "off"}`,
  );
  const bulk = useAction((v: { on: boolean }) =>
    api(`/api/prs/shepherd`, { method: "POST", body: { on: v.on, ...(repo ? { repo } : {}) } }),
  );
  const defaults = useAction(
    (on: boolean) => api(R("config", "config"), { method: "PATCH", body: { prShepherd: on ? "on" : "off" } }),
    (_r, on) => `New PRs will ${on ? "be shepherded" : "only be watched"}`,
  );

  const all = prs.data ?? [];
  const repos = [...new Set(all.map((p) => p.repo).filter((r): r is string => !!r))].sort();
  const shown = all.filter(
    (p) =>
      (!repo || p.repo === repo) && (filter === "all" || (filter === "on" ? p.shepherd : filter === "off" ? !p.shepherd : p.to_fix > 0)),
  );
  const scope = repo ? all.filter((p) => p.repo === repo) : all;
  const on = scope.filter((p) => p.shepherd).length;

  return (
    <>
      <PageHeader
        title="Pull requests"
        sub="Every open PR Radar follows. Shepherded ones get a worker whenever they need work (a failing check, a conflict, a review thread), or a drafted review when yours is requested. Switch one off and Radar only watches it: nothing is spent on it, and a round already queued goes back to the backlog."
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={bulk.isPending || on === scope.length} onClick={() => bulk.mutate({ on: true })}>
            All on{repo ? ` in ${repo}` : ""}
          </Button>
          <Button size="sm" variant="outline" disabled={bulk.isPending || on === 0} onClick={() => bulk.mutate({ on: false })}>
            All off{repo ? ` in ${repo}` : ""}
          </Button>
        </div>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
          {FILTERS.map(([f, label]) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={cn(
                "rounded-md px-3 py-1 text-sm text-muted-foreground hover:text-foreground",
                f === filter && "bg-background text-heading shadow-xs",
              )}
            >
              {label}
            </button>
          ))}
        </div>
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
            aria-label="Shepherd new PRs"
          />
          Shepherd new PRs
        </label>
      </div>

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
                  <TD className="min-w-0 max-w-[32rem]">
                    <div className="flex items-baseline gap-2">
                      <a
                        href={p.url}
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
                      {p.repo ? <Badge>{p.repo}</Badge> : null}
                      {p.kind === "review" ? <Badge variant="outline">your review{p.author ? ` · ${p.author}` : ""}</Badge> : null}
                      {p.draft ? <Badge variant="outline">draft</Badge> : null}
                    </div>
                  </TD>
                  <TD className={cn("text-sm", p.to_fix > 0 && p.shepherd && "text-warning")}>{p.waiting}</TD>
                  <TD className="font-mono text-xs">
                    {p.ticket ? <a href={href("ticket", p.ticket)}>{p.ticket}</a> : <span className="text-muted-foreground">none</span>}
                  </TD>
                  <TD className="pr-4 text-right text-xs text-muted-foreground whitespace-nowrap">
                    {p.read_at ? `${ago(p.read_at)} ago` : "not yet"}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      ) : (
        <Empty icon={<GitPullRequestIcon />} title={all.length ? "None match" : "No open PRs"}>
          {all.length
            ? null
            : "Radar follows PRs from its own branches, ones you hand it (radar pr adopt), and ones where your review is requested."}
        </Empty>
      )}
    </>
  );
}
