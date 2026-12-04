import { PlusIcon, ScaleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { api, R, type Rule, useAction, useApi } from "@/lib/api";
import { href, navigate } from "@/lib/router";
import { cn } from "@/lib/utils";

const TABS = [
  ["proposed", "Waiting for you"],
  ["accepted", "Accepted"],
  ["candidate", "Candidates"],
  ["retired", "Retired"],
] as const;

export function Rules({ status }: { status: string }) {
  const rules = useApi<Rule[]>(`${R("rule")}?status=${status}`);
  const patch = useAction(
    (v: { id: string; status: string; msg: string }) => api(R("rule", v.id), { method: "PATCH", body: { status: v.status } }),
    (_r, v) => v.msg,
  );
  return (
    <>
      <PageHeader
        title="Rules"
        sub="Accepted rules reach every agent working in their scope. Candidates are learned from your edits and become proposals once enough independent evidence agrees. Only you accept."
      >
        <Button asChild variant="outline">
          <a href="#/new/rule">
            <PlusIcon /> New rule
          </a>
        </Button>
      </PageHeader>
      <div className="mb-4 flex w-fit flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
        {TABS.map(([s, label]) => (
          <button
            key={s}
            type="button"
            onClick={() => navigate(`/rules?status=${s}`)}
            className={cn(
              "rounded-md px-3 py-1 text-sm text-muted-foreground hover:text-foreground",
              s === status && "bg-background text-heading shadow-xs",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {rules.isLoading ? (
        <Skeleton className="h-60" />
      ) : rules.data?.length ? (
        <div className="flex flex-col divide-y rounded-lg border bg-card">
          {rules.data.map((r) => (
            <div key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <a href={href("r", "rule", r.id)} className="text-heading">
                  {r.statement}
                </a>
                <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                  <Badge variant={r.strength === "must" ? "signal" : "outline"}>{r.strength}</Badge>
                  <Badge>{r.domain}</Badge>
                  <Badge>{r.scope}</Badge>
                  <span>
                    {r.source.replace(/_/g, " ")} · {r.evidence.length} evidence{r.applied_count ? ` · applied ${r.applied_count}×` : ""}
                  </span>
                </div>
              </div>
              <div className="flex gap-1.5">
                {r.status === "candidate" ? (
                  <Button size="sm" variant="outline" onClick={() => patch.mutate({ id: r.id, status: "proposed", msg: "Proposed" })}>
                    Propose
                  </Button>
                ) : null}
                {r.status === "proposed" ? (
                  <Button size="sm" onClick={() => patch.mutate({ id: r.id, status: "accepted", msg: "Accepted: agents follow it now" })}>
                    Accept
                  </Button>
                ) : null}
                {r.status !== "retired" ? (
                  <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: r.id, status: "retired", msg: "Retired" })}>
                    Retire
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => patch.mutate({ id: r.id, status: "candidate", msg: "Back to candidate" })}
                  >
                    Restore
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty icon={<ScaleIcon />} title="None here" />
      )}
    </>
  );
}
