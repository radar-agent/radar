// Events from the lanes: one opened (what it was, who did it, the delegation it's part of, the ticket's other events),
// and a worker's own list under its panel.
import { ArrowRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dayClock, EV_LABEL, EV_VAR, type Fleet, fmtDur, type LaneEvent } from "@/lib/fleet";
import { href } from "@/lib/router";
import { agoText } from "@/lib/utils";
import { EV_ICON } from "./Lanes";

const laneName = (l: string) => (l === "radar" ? "Radar" : l === "you" ? "You" : l);

function EventList({ evs, onOpenEvent }: { evs: LaneEvent[]; onOpenEvent?: (e: LaneEvent) => void }) {
  return (
    <ol className="flex flex-col gap-0.5">
      {evs.map((x) => {
        const I = EV_ICON[x.kind];
        const body = (
          <>
            <I className="mt-0.5 size-3.5 shrink-0" style={{ color: EV_VAR[x.kind] }} />
            <span className="min-w-0 flex-1 truncate" title={x.text}>
              {x.text}
            </span>
            <span className="shrink-0 font-mono text-[0.65rem] text-muted-foreground">
              {laneName(x.lane)} · {dayClock(x.at)}
            </span>
          </>
        );
        return (
          <li key={x.seq}>
            {onOpenEvent ? (
              <button
                type="button"
                onClick={() => onOpenEvent(x)}
                className="flex w-full gap-2 rounded px-1 py-0.5 text-left text-sm hover:bg-muted"
              >
                {body}
              </button>
            ) : (
              <div className="flex gap-2 px-1 py-0.5 text-sm">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A worker's events in the window, newest first, under its panel. */
export function AgentEvents({ f, ticket }: { f: Fleet; ticket: string }) {
  const evs = f.events
    .filter((e) => e.ticket === ticket)
    .slice(-30)
    .reverse();
  if (!evs.length) return null;
  return (
    <div>
      <h3 className="plot-label mb-1 text-muted-foreground">
        What happened in the last {f.range} ({evs.length})
      </h3>
      <EventList evs={evs} />
    </div>
  );
}

/** One event from a lane. */
export function EventPanelBody({
  e,
  f,
  onOpenEvent,
  onOpenWorker,
}: {
  e: LaneEvent;
  f: Fleet;
  onOpenEvent: (e: LaneEvent) => void;
  onOpenWorker: (ticket: string) => void;
}) {
  const Icon = EV_ICON[e.kind];
  const d = f.delegations.find((x) => x.fromSeq === e.seq || x.toSeq === e.seq);
  const others = e.ticket ? f.events.filter((x) => x.ticket === e.ticket && x.seq !== e.seq).slice(-20) : [];
  const agent = e.ticket ? f.agents.find((a) => a.ticket === e.ticket) : undefined;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-start gap-2.5">
        <span
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border"
          style={{ color: EV_VAR[e.kind], borderColor: EV_VAR[e.kind] }}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="text-heading">{e.text}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {EV_LABEL[e.kind]} by <span className="font-mono">{e.actor}</span> · {dayClock(e.at)} · {agoText(e.at)}
          </div>
        </div>
      </div>
      {d ? (
        <div className="rounded-md border px-3 py-2">
          <h3 className="plot-label mb-1 text-muted-foreground">Delegated</h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-mono text-heading">{laneName(d.from)}</span> {d.kind} <span className="font-mono">{d.ticket}</span> at{" "}
            {dayClock(d.fromAt)}
            <ArrowRightIcon className="size-3.5 text-muted-foreground" />
            <span className="font-mono text-heading">{d.to}</span> claimed it {fmtDur(d.toAt - d.fromAt)} later
          </div>
        </div>
      ) : null}
      {others.length ? (
        <div>
          <h3 className="plot-label mb-1 text-muted-foreground">The ticket's other events here ({others.length})</h3>
          <EventList evs={others} onOpenEvent={onOpenEvent} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {e.ticket ? (
          <Button size="sm" variant="outline" asChild>
            <a href={href("ticket", e.ticket)}>Open {e.ticket}</a>
          </Button>
        ) : null}
        {agent ? (
          <Button size="sm" onClick={() => onOpenWorker(agent.ticket)}>
            {agent.running ? "Its worker, live" : "Its worker's last run"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
