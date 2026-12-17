// A stream's team: Radar as captain, a progress bar with one segment per ticket, the members by role (each with its
// configuration, what it's doing, and the tickets handed to it as chips), and the dependency graph beside them.
// Pointing at a segment or a chip lights that ticket's chain in the graph; clicking a running one opens its worker.
import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/misc";
import { Tip } from "@/components/ui/tooltip";
import type { GraphNode, StreamPage, Tone } from "@/lib/api";
import type { Fleet } from "@/lib/fleet";
import { depths, shortRoute, TONE_LABEL, toneVar } from "@/lib/graph";
import { href, navigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { CaptainCard } from "./Network";

const WorkGraph = lazy(() => import("@/components/WorkGraph"));
const TONES: Tone[] = ["done", "working", "waiting", "queued", "failed", "cancelled"];
type Chip = StreamPage["roles"][number]["tickets"][number];

/** A ticket as a small chip: its state's colour (with its label in the tooltip), its id. */
function TicketChip({
  t,
  n,
  lit,
  onLit,
  open,
}: {
  t: Chip;
  n?: GraphNode;
  lit: boolean;
  onLit: (id: string | null) => void;
  open: (id: string) => void;
}) {
  const running = Boolean(n?.worker);
  return (
    <Tip
      label={
        <span>
          <span className="text-heading">{t.id}</span> · {TONE_LABEL[t.tone]}
          {running ? " · running: click for its worker" : ""}
          <br />
          {t.title}
        </span>
      }
    >
      <button
        type="button"
        onClick={() => open(t.id)}
        onMouseEnter={() => onLit(t.id)}
        onMouseLeave={() => onLit(null)}
        onFocus={() => onLit(t.id)}
        onBlur={() => onLit(null)}
        aria-label={`${t.id}, ${TONE_LABEL[t.tone]}: ${t.title}`}
        className={cn(
          "inline-flex h-5 items-center gap-1 rounded-full border px-1.5 font-mono text-[0.65rem] transition-[border-color,background-color]",
          lit ? "border-ring bg-accent text-heading" : "text-muted-foreground hover:text-heading",
          t.tone === "cancelled" && "line-through opacity-60",
        )}
      >
        <span className={cn("size-1.5 rounded-full", running && "animate-pulse")} style={{ background: toneVar(t.tone) }} />
        {t.id.replace(/^rd-/, "")}
      </button>
    </Tip>
  );
}

export function TeamView({
  d,
  f,
  lit,
  onLit,
  onOpenWorker,
}: {
  d: StreamPage;
  f: Fleet | undefined;
  lit: string | null;
  onLit: (id: string | null) => void;
  onOpenWorker: (id: string) => void;
}) {
  const nodes = new Map(d.graph.nodes.map((n) => [n.id, n]));
  const tickets = d.graph.nodes.filter((n) => n.type !== "epic");
  const deep = depths(d.graph.nodes, d.graph.edges);
  const ordered = [...tickets].sort(
    (a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone) || (deep.get(a.id) ?? 0) - (deep.get(b.id) ?? 0) || a.id.localeCompare(b.id),
  );
  const byTone = (t: Tone) => tickets.filter((n) => n.tone === t).length;
  const open = (id: string) => (nodes.get(id)?.worker ? onOpenWorker(id) : navigate(href("ticket", id)));
  // Failed or blocked first, then whoever is working, then the rest.
  const rank = (r: StreamPage["roles"][number]) =>
    r.tickets.some((t) => t.tone === "failed")
      ? 0
      : r.tickets.some((t) => t.tone === "waiting")
        ? 1
        : r.tickets.some((t) => nodes.get(t.id)?.worker)
          ? 2
          : 3;
  const roles = [...d.roles].sort((a, b) => rank(a) - rank(b) || b.total - a.total);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        {f ? <CaptainCard f={f} scope={d.stream?.name ?? "General"} /> : <Skeleton className="h-10" />}
        {tickets.length ? (
          <div>
            <div
              className="grid auto-rows-[0.75rem] grid-cols-[repeat(auto-fit,minmax(3px,1fr))] gap-[2px]"
              role="img"
              aria-label={TONES.map((t) => `${byTone(t)} ${TONE_LABEL[t].toLowerCase()}`).join(", ")}
            >
              {ordered.map((n) => (
                <Tip
                  key={n.id}
                  label={
                    <span>
                      <span className="text-heading">{n.id}</span> · {TONE_LABEL[n.tone]}
                      <br />
                      {n.title}
                    </span>
                  }
                >
                  <button
                    type="button"
                    onClick={() => open(n.id)}
                    onMouseEnter={() => onLit(n.id)}
                    onMouseLeave={() => onLit(null)}
                    aria-label={`${n.id}: ${TONE_LABEL[n.tone]}`}
                    className={cn(
                      "rounded-[2px] transition-[opacity,transform] first:rounded-l-[4px] last:rounded-r-[4px]",
                      lit && lit !== n.id && "opacity-35",
                      lit === n.id && "scale-y-125",
                    )}
                    style={{ background: toneVar(n.tone), opacity: n.tone === "cancelled" && lit !== n.id ? 0.4 : undefined }}
                  />
                </Tip>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {TONES.filter(byTone).map((t) => (
                <span key={t} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: toneVar(t), opacity: t === "cancelled" ? 0.4 : 1 }} />
                  <span className="font-mono text-heading">{byTone(t)}</span> {TONE_LABEL[t].toLowerCase()}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No tickets in this stream yet.</p>
        )}
        <div className="flex flex-col divide-y rounded-lg border">
          {roles.length ? (
            roles.map((r) => {
              const running = r.tickets.filter((t) => nodes.get(t.id)?.worker);
              const failed = r.tickets.filter((t) => t.tone === "failed").length;
              const waiting = r.tickets.filter((t) => t.tone === "waiting").length;
              const groups = (["radar", "you", "agent"] as const)
                .map((by) => ({ by, list: r.tickets.filter((t) => t.by === by) }))
                .filter((g) => g.list.length);
              return (
                <div key={r.role} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={cn("size-2 shrink-0 rounded-full", running.length && "animate-pulse")}
                      style={{
                        background: toneVar(
                          failed ? "failed" : running.length ? "working" : waiting ? "waiting" : r.done === r.total ? "done" : "queued",
                        ),
                      }}
                    />
                    <span className="font-medium text-heading">{r.role}</span>
                    {r.routes.length ? (
                      <Tip
                        label={
                          <span>
                            Its configurations here, newest first:
                            <br />
                            {r.routes.map((x) => (
                              <span key={x} className="block font-mono">
                                {x}
                              </span>
                            ))}
                          </span>
                        }
                      >
                        <span className="max-w-[16rem] truncate rounded border px-1.5 font-mono text-[0.65rem] text-muted-foreground">
                          {shortRoute(r.routes[0] ?? "")}
                          {r.routes.length > 1 ? ` +${r.routes.length - 1}` : ""}
                        </span>
                      </Tip>
                    ) : (
                      <span className="text-[0.7rem] text-muted-foreground">not run yet</span>
                    )}
                    <span className="ml-auto font-mono text-[0.7rem] text-muted-foreground">
                      {failed ? <span style={{ color: toneVar("failed") }}>{failed} failed · </span> : null}
                      {waiting ? <span style={{ color: toneVar("waiting") }}>{waiting} waiting · </span> : null}
                      {r.done}/{r.total} done
                    </span>
                  </div>
                  <div className="flex min-w-0 gap-1 text-xs text-muted-foreground">
                    {running.length ? (
                      <>
                        <span className="shrink-0">Working on</span>
                        <button
                          type="button"
                          className="min-w-0 truncate text-left text-heading hover:underline"
                          title={running[0]?.title}
                          onClick={() => onOpenWorker(running[0]?.id ?? "")}
                        >
                          {running[0]?.title}
                        </button>
                        {running.length > 1 ? <span className="shrink-0">and {running.length - 1} more</span> : null}
                      </>
                    ) : (
                      <span className="truncate">
                        {failed
                          ? "Stopped on a failure: see the red ticket"
                          : waiting
                            ? "Waiting on an answer"
                            : r.done === r.total
                              ? "All done"
                              : "Idle: its next ticket is queued"}
                      </span>
                    )}
                  </div>
                  {groups.map((g) => (
                    <div key={g.by} className="flex flex-wrap items-center gap-1">
                      <span className="mr-1 text-[0.7rem] text-muted-foreground">
                        {g.by === "radar" ? "assigned by Radar" : g.by === "you" ? "from you" : "proposed by an agent"}
                      </span>
                      {g.list.map((t) => (
                        <TicketChip key={t.id} t={t} n={nodes.get(t.id)} lit={lit === t.id} onLit={onLit} open={open} />
                      ))}
                    </div>
                  ))}
                </div>
              );
            })
          ) : (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">Nobody yet.</p>
          )}
        </div>
      </div>
      <div className="min-w-0">
        {d.graph.nodes.length ? (
          <Suspense fallback={<Skeleton className="h-[480px]" />}>
            <WorkGraph graph={d.graph} height={520} focus={lit} onOpenWorker={onOpenWorker} />
          </Suspense>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing to draw yet.</p>
        )}
      </div>
    </div>
  );
}
