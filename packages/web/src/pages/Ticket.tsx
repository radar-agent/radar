import { PencilIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { TicketRuns } from "@/components/InsightsLazy";
import { Confirm } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Markdown, PageHeader, Skeleton } from "@/components/ui/misc";
import { api, type Event, R, type Relation, type Ticket, useAction, useApi } from "@/lib/api";
import { href } from "@/lib/router";
import { ago, when } from "@/lib/utils";
import { WorkerLive } from "./WorkerLive";

const MOVES: Record<string, [string, string, ("default" | "outline" | "destructive")?][]> = {
  backlog: [
    ["todo", "Queue it", "default"],
    ["cancelled", "Cancel", "destructive"],
  ],
  todo: [
    ["backlog", "Move to backlog"],
    ["cancelled", "Cancel", "destructive"],
  ],
  in_progress: [
    ["review", "Stop and review"],
    ["todo", "Stop and requeue"],
    ["cancelled", "Cancel", "destructive"],
  ],
  review: [
    ["done", "Approve", "default"],
    ["todo", "Send back"],
    ["cancelled", "Cancel", "destructive"],
  ],
  done: [["todo", "Reopen"]],
  cancelled: [["todo", "Reopen"]],
};
const INVERSE: Record<string, string> = { blocks: "blocked by", parent_of: "child of", discovered_from: "led to" };

export function TicketPage({ id }: { id: string }) {
  const uid = useId();
  const t = useApi<Ticket>(R("ticket", id));
  const rels = useApi<Relation[]>(`${R("relation")}?ticket=${encodeURIComponent(id)}`);
  const events = useApi<Event[]>(`${R("event")}?ticket=${encodeURIComponent(id)}&limit=40`);
  const [cancel, setCancel] = useState(false);
  const patch = useAction(
    (body: Record<string, unknown>) => api(R("ticket", id), { method: "PATCH", body }),
    (_r, b) => (b.status ? `${id} → ${String(b.status).replace("_", " ")}` : "Saved"),
  );
  if (t.isLoading || !t.data) return <Skeleton className="h-[60vh]" />;
  const x = t.data;
  const box = (title: string, html?: string | null) =>
    html ? (
      <Card>
        <CardContent>
          <CardTitle className="mb-2">{title}</CardTitle>
          <Markdown html={html} />
        </CardContent>
      </Card>
    ) : null;
  return (
    <>
      <PageHeader
        eyebrow={
          <>
            {x.id} · {x.type} · P{x.priority}
          </>
        }
        title={x.title}
      >
        {(MOVES[x.status] ?? []).map(([to, label, variant]) => (
          <Button
            key={to}
            variant={variant ?? "outline"}
            size="sm"
            onClick={() => (to === "cancelled" ? setCancel(true) : patch.mutate({ status: to }))}
          >
            {label}
          </Button>
        ))}
        <Button asChild variant="ghost" size="sm">
          <a href={`#/r/ticket/${encodeURIComponent(id)}/edit`}>
            <PencilIcon /> Edit
          </a>
        </Button>
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-4">
          {x.status === "in_progress" ? <WorkerLive id={x.id} /> : null}
          {box("Story", x._html?.story)}
          {box("Brief", x._html?.brief)}
          {x.acceptance.length ? (
            <Card>
              <CardContent className="flex flex-col gap-2">
                <CardTitle className="mb-1">Acceptance</CardTitle>
                {x.acceptance.map((a, i) => (
                  <label key={a.text} htmlFor={`${uid}-acceptance-${i}`} className="flex items-start gap-2.5 text-sm">
                    <Checkbox
                      id={`${uid}-acceptance-${i}`}
                      className="mt-0.5"
                      checked={a.done}
                      onCheckedChange={() =>
                        patch.mutate({ acceptance: JSON.stringify(x.acceptance.map((b, j) => (j === i ? { ...b, done: !b.done } : b))) })
                      }
                    />
                    <span className={a.done ? "text-muted-foreground line-through" : ""}>{a.text}</span>
                  </label>
                ))}
              </CardContent>
            </Card>
          ) : null}
          {box("Handoff", x._html?.handoff)}
          {x.last_error ? (
            <Card className="border-destructive/40">
              <CardContent>
                <CardTitle className="mb-2 text-destructive">Last error · {x.attempts} attempt(s)</CardTitle>
                <p className="text-sm">{x.last_error}</p>
              </CardContent>
            </Card>
          ) : null}
          {box("Context", x._html?.context)}
          {x._notes?.length ? (
            <Card>
              <CardContent>
                <CardTitle className="mb-3">Notes</CardTitle>
                <ol className="flex flex-col gap-3">
                  {x._notes.map((n) => (
                    <li key={`${n.at}-${n.by}`} className="text-sm">
                      <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        <span>{ago(n.at)} ago</span>
                        <span>{n.by}</span>
                        <span>{n.kind}</span>
                      </div>
                      <Markdown html={n.html} />
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardContent>
              <CardTitle className="mb-3">History</CardTitle>
              <ol className="relative flex flex-col gap-3 border-l pl-4">
                {(events.data ?? []).map((e) => (
                  <li key={e.seq} className="text-sm">
                    <span className="absolute -left-[4.5px] mt-1.5 size-2 rounded-full bg-border" />
                    <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                      <span>{ago(e.at)} ago</span>
                      <span>{e.actor}</span>
                    </div>
                    <div>
                      <span className="font-medium">{e.kind.replace(/_/g, " ")}</span>{" "}
                      <span className="text-xs text-muted-foreground">{JSON.stringify(e.payload).slice(0, 160)}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-6">
          <Card>
            <CardContent className="flex flex-col gap-3 text-sm">
              <Field label="Status">
                <Badge variant="signal">{x.status.replace("_", " ")}</Badge>
              </Field>
              {x.repo ? (
                <Field label="Repo">
                  <a href="#/repos">{x.repo}</a>
                </Field>
              ) : null}
              {x.branch ? (
                <Field label="Branch">
                  <code className="font-mono text-xs">{x.branch}</code>
                </Field>
              ) : null}
              {x.role ? <Field label="Role">{x.role}</Field> : null}
              {(x.facts ?? []).map((f) => (
                <Field key={`${f.label}${f.text}`} label={f.label}>
                  {f.url ? (
                    <a href={f.url} target="_blank" rel="noreferrer">
                      {f.text}
                    </a>
                  ) : (
                    f.text
                  )}
                </Field>
              ))}
              {x.claimed_by ? (
                <Field label="Claimed by">
                  {x.claimed_by}
                  {x.lease_expires_at ? `, lease until ${new Date(x.lease_expires_at).toLocaleTimeString()}` : ""}
                </Field>
              ) : null}
              {x.labels.length ? (
                <Field label="Labels">
                  <div className="flex flex-wrap gap-1">
                    {x.labels.map((l) => (
                      <Badge key={l}>{l}</Badge>
                    ))}
                  </div>
                </Field>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Created {when(x.created_at)} by {x.created_by}
              </p>
            </CardContent>
          </Card>
          {rels.data?.length ? (
            <Card>
              <CardContent className="flex flex-col gap-1.5 text-sm">
                <CardTitle className="mb-1">Links</CardTitle>
                {rels.data.map((r) => {
                  const mine = r.src === id;
                  return (
                    <div key={`${r.src}${r.kind}${r.dst}`} className="flex gap-2">
                      <span className="text-muted-foreground">{mine ? r.kind.replace(/_/g, " ") : (INVERSE[r.kind] ?? r.kind)}</span>
                      <a href={href("ticket", mine ? r.dst : r.src)} className="font-mono text-xs leading-5">
                        {mine ? r.dst : r.src}
                      </a>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
      <TicketRuns id={x.id} running={x.status === "in_progress"} />
      <Confirm
        open={cancel}
        onOpenChange={setCancel}
        title={`Cancel ${id}?`}
        description="It leaves the queue. Its history and branch stay, and you can reopen it."
        confirm="Cancel ticket"
        destructive
        onConfirm={() => patch.mutate({ status: "cancelled" })}
      />
    </>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <div className="mb-0.5 font-mono text-[0.65rem] uppercase tracking-wider text-muted-foreground">{label}</div>
    {children}
  </div>
);
