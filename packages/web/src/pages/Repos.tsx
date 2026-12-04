import { ChevronRightIcon, FolderGit2Icon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { type Catalog, SettingsSections } from "@/components/Settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { api, type Pool, R, type Repo, useAction, useApi } from "@/lib/api";
import { href } from "@/lib/router";
import { ago, cn } from "@/lib/utils";

/** A repo's settings from the catalog, folded away until asked for: the everyday ones, then Advanced. */
function RepoSettings({ repo, catalog }: { repo: Repo; catalog: Catalog }) {
  const [open, setOpen] = useState(false);
  const save = useAction((patch: Record<string, unknown>) => api(R("repo", repo.name), { method: "PATCH", body: patch }), "Saved");
  return (
    <div className="mt-3 border-t pt-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-4 transition-transform", open && "rotate-90")} />
        Settings
      </button>
      {open ? (
        <div className="mt-2">
          <SettingsSections
            catalog={{
              ...catalog,
              settings: catalog.settings.map((s) =>
                s.managedAt?.cli ? { ...s, managedAt: { ...s.managedAt, cli: s.managedAt.cli.replace("<repo>", repo.name) } } : s,
              ),
            }}
            scope="repo"
            values={repo as unknown as Record<string, unknown>}
            onSave={(p) => save.mutate(p)}
            busy={save.isPending}
          />
        </div>
      ) : null}
    </div>
  );
}

const landsAs = (r: Repo) => (r.land === "local" ? "lands on local trunks" : "a PR per ticket");

export function Repos() {
  const p = useApi<Pool>("/api/pool");
  const catalog = useApi<Catalog>("/api/settings");
  return (
    <>
      <PageHeader
        title="Repos and checkouts"
        sub="Each repo has a fixed pool of checkouts. A worker leases one, and when it's done the work is committed to its branch and the checkout goes back for the next ticket; nothing piles up."
      >
        <Button asChild variant="outline">
          <a href="#/new/repo">
            <PlusIcon /> Add a repo
          </a>
        </Button>
      </PageHeader>
      {p.isLoading ? (
        <Skeleton className="h-60" />
      ) : p.data?.length ? (
        <div className="flex flex-col gap-4">
          {p.data.map(({ repo: r, health, slots }) => (
            <div key={r.name} className="rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <a href={href("r", "repo", r.name)} className="font-heading text-lg text-heading">
                  {r.name}
                </a>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{r.path}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge variant="signal">
                  {slots.filter((s) => s.state === "leased").length} of {r.pool_size} in use
                </Badge>
                <Badge>base {r.base}</Badge>
                <Badge>{landsAs(r)}</Badge>
                <Badge>{r.push_remote ? `pushes to ${r.push_remote} on ${r.push_on}` : "never pushes"}</Badge>
              </div>
              <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {/* Slots are numbered from 1. */}
                {Array.from({ length: r.pool_size }, (_, i) => ({ n: i + 1, s: slots.find((x) => x.idx === i + 1) ?? null })).map(
                  ({ n, s }) => (
                    <div
                      key={n}
                      className={cn(
                        "rounded-md border px-3 py-2 text-sm",
                        !s && "border-dashed",
                        s?.state === "leased" && "border-primary/50 bg-primary/5",
                        s?.state === "broken" && "border-warning/60 bg-warning/5",
                      )}
                    >
                      <div className="flex items-center justify-between font-mono text-xs text-muted-foreground">
                        <span>
                          slot-{n}
                          {s?.stream ? ` · ${s.stream}` : ""}
                        </span>
                        <span>{s ? s.state : "not made yet"}</span>
                      </div>
                      <div className="mt-1 truncate">
                        {s?.ticket ? (
                          <a href={href("ticket", s.ticket)}>{s.ticket}</a>
                        ) : (
                          <span className="text-muted-foreground">{s ? "free" : "made on first use"}</span>
                        )}
                      </div>
                      {s?.broken_why || s?.last_used_at ? (
                        <div className="truncate text-xs text-muted-foreground">{s.broken_why ?? `used ${ago(s.last_used_at)} ago`}</div>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
              {health.prunable.length || health.foreign.length ? (
                <p className="mt-3 text-xs text-warning">
                  {health.prunable.length} stale worktree entr(ies), {health.foreign.length} worktree(s) Radar doesn't manage: run radar
                  doctor
                </p>
              ) : null}
              {catalog.data ? <RepoSettings repo={r} catalog={catalog.data} /> : null}
            </div>
          ))}
        </div>
      ) : (
        <Empty icon={<FolderGit2Icon />} title="No repos yet">
          Add one here or with <code className="font-mono">radar repo add &lt;path&gt;</code>.
        </Empty>
      )}
    </>
  );
}
