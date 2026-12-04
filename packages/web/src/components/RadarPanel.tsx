// Talking to Radar (src/lead/chat.ts): where Radar's tab stands and where a message goes, Radar's side of the
// conversation folded from its session log (what each side said in full; each tool call one line that opens on click),
// and a message box. Enter sends, Shift+Enter makes a new line. A message goes into Radar's tab as if you'd typed it
// there, when Radar is at rest with an empty input box; otherwise it waits in a queue, shown here until Radar has it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  LoaderIcon,
  MessageSquareTextIcon,
  ScissorsIcon,
  TerminalIcon,
  Undo2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type FoldItem, type Lead, type LeadMessage, type LeadState, type LeadTranscript } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Markdown } from "./ui/misc";
import { Tip } from "./ui/tooltip";

/** Radar's tab's state, polled while something shows it (the server looks at most every 1.5 seconds). */
export const useLead = () => useQuery<Lead>({ queryKey: ["/api/lead"], queryFn: () => api<Lead>("/api/lead"), refetchInterval: 4000 });

export const STATE_LABEL: Record<LeadState, string> = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting on you in its tab",
  "no-tab": "No tab open",
  unknown: "Can't see its tab",
};
const STATE_TONE: Record<LeadState, string> = {
  idle: "bg-[var(--color-status-done)]",
  working: "bg-[var(--color-status-working)] animate-pulse",
  waiting: "bg-[var(--color-status-waiting)]",
  "no-tab": "bg-muted-foreground/40",
  unknown: "bg-muted-foreground/40",
};

export function StateDot({ state, className }: { state: LeadState; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", STATE_TONE[state], className)} />;
}

const time = (ms: number | null) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const exact = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "unknown time");

/** One tool call, collapsed to its line; open, its input and result. */
function ToolLine({ item, running }: { item: Extract<FoldItem, { kind: "tool" }>; running: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="group/tool">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left font-mono text-[0.72rem] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:outline-none"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
        <WrenchIcon className="size-3 shrink-0 opacity-60" />
        <span className="min-w-0 flex-1 truncate" title={item.line}>
          {item.line}
        </span>
        {item.result === null ? (
          running ? (
            <LoaderIcon className="size-3 shrink-0 animate-spin" aria-label="running" />
          ) : null
        ) : item.error ? (
          <XIcon className="size-3 shrink-0 text-destructive" aria-label="failed" />
        ) : (
          <CheckIcon className="size-3 shrink-0 text-[var(--color-status-done)]" aria-label="done" />
        )}
        <span className="hidden shrink-0 text-[0.65rem] opacity-0 transition-opacity group-hover/tool:opacity-100 sm:inline">
          {time(item.at)}
        </span>
      </button>
      {open ? (
        <div className="mt-1 mb-2 ml-5 flex flex-col gap-1.5 text-[0.72rem]">
          <div className="text-muted-foreground">
            {item.name} · {exact(item.at)}
          </div>
          <pre className="max-h-56 overflow-auto rounded-md border bg-muted/50 p-2 font-mono whitespace-pre-wrap break-words">
            {item.input}
          </pre>
          {item.result !== null ? (
            <pre
              className={cn(
                "max-h-56 overflow-auto rounded-md border p-2 font-mono whitespace-pre-wrap break-words",
                item.error ? "border-destructive/40 bg-destructive/5" : "bg-background",
              )}
            >
              {item.result || "(no output)"}
            </pre>
          ) : (
            <div className="text-muted-foreground">No result yet.</div>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** A line Radar's own code put in the conversation (the conductor's news): one line, open on click. */
function NoteLine({ item }: { item: Extract<FoldItem, { kind: "note" }> }) {
  const [open, setOpen] = useState(false);
  const label = item.from === "harness" ? "the harness" : item.from;
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[0.72rem] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:outline-none"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
        <MessageSquareTextIcon className="size-3 shrink-0 opacity-60" />
        <span className="shrink-0 font-medium">From {label}:</span>
        <span className="min-w-0 flex-1 truncate">{item.text.replace(/^\[[^\]]+\]\s*/, "")}</span>
      </button>
      {open ? (
        <pre className="mt-1 mb-2 ml-5 max-h-56 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-[0.72rem] whitespace-pre-wrap break-words">
          {item.text}
        </pre>
      ) : null}
    </li>
  );
}

function PersonBubble({ text, at, children, pending }: { text: string; at: number | null; children?: React.ReactNode; pending?: boolean }) {
  return (
    <li className="flex flex-col items-end gap-1 py-1">
      <Tip label={exact(at)}>
        <div
          className={cn(
            "max-w-[88%] rounded-2xl rounded-br-md px-3 py-2 text-sm whitespace-pre-wrap break-words text-foreground",
            pending ? "border border-dashed border-primary/50 bg-primary/5" : "bg-primary/10",
          )}
        >
          {text}
        </div>
      </Tip>
      {children}
    </li>
  );
}

/** Where a message sent from here is: waiting, typed into the tab, or in Radar's conversation. */
function MessageState({ m, readable, onDrop }: { m: LeadMessage; readable: boolean; onDrop?: () => void }) {
  if (m.state === "queued")
    return (
      <div className="flex items-center gap-2 text-[0.7rem] text-muted-foreground">
        <ClockIcon className="size-3 text-[var(--color-status-waiting)]" />
        <Tip label={m.why ?? "Waiting for Radar to be idle with an empty input box"}>
          <span>Queued: goes in when Radar is idle</span>
        </Tip>
        {onDrop ? (
          <button type="button" onClick={onDrop} className="flex items-center gap-1 rounded px-1 hover:bg-muted hover:text-foreground">
            <Undo2Icon className="size-3" />
            Take back
          </button>
        ) : null}
      </div>
    );
  if (m.state === "dropped")
    return <div className="text-[0.7rem] text-muted-foreground line-through decoration-muted-foreground/50">Taken back</div>;
  return (
    <div className="flex items-center gap-1.5 text-[0.7rem] text-muted-foreground">
      {m.seen ? <CheckIcon className="size-3 text-[var(--color-status-done)]" /> : <TerminalIcon className="size-3" />}
      <Tip label={`Typed into Radar's tab at ${exact(m.typedAt)}`}>
        <span>
          {m.seen ? "Radar has it" : readable ? "Typed into Radar's tab; waiting to show in its conversation" : "Typed into Radar's tab"}
        </span>
      </Tip>
    </div>
  );
}

/** The path a message takes, with how far along things are: you → Radar's tab → Radar's conversation. */
function PathLine({ lead }: { lead: Lead }) {
  const s = lead.status;
  const tabOk = s.state !== "no-tab" && s.state !== "unknown";
  const step = (ok: boolean, label: string, tip: string) => (
    <Tip label={tip}>
      <span className={cn("flex items-center gap-1 rounded px-1 py-0.5", ok ? "text-foreground" : "text-muted-foreground")}>
        <span className={cn("size-1.5 rounded-full", ok ? "bg-[var(--color-status-done)]" : "bg-muted-foreground/40")} />
        {label}
      </span>
    </Tip>
  );
  return (
    <div className="flex flex-wrap items-center gap-0.5 font-mono text-[0.66rem] text-muted-foreground">
      {step(true, "you", "Your message, from this page (with the UI's session token)")}
      <ChevronRightIcon className="size-3" />
      {step(tabOk, "radar tab", tabOk ? `Typed into the radar tab (pane ${s.pane}); Herdr says the agent is ${s.agent ?? "?"}` : s.says)}
      <ChevronRightIcon className="size-3" />
      {step(
        lead.session.readable,
        lead.session.label ?? "conversation",
        `${lead.session.route ? `On ${lead.session.route}. ` : ""}${
          lead.session.readable
            ? `Read back from ${lead.session.label}'s conversation${lead.session.id ? ` ${lead.session.id}` : ""}${lead.session.file ? `\n${lead.session.file}` : ""}`
            : (lead.session.why ?? "")
        }`,
      )}
    </div>
  );
}

export function RadarPanel({
  className,
  autoFocus = false,
  compact = false,
  actions,
}: {
  className?: string;
  autoFocus?: boolean;
  compact?: boolean;
  actions?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const lead = useLead();
  // Keyed by the conversation Radar is in now: when it switches harness (either way) or starts another conversation,
  // the panel reads that one at once, without a reload.
  const sessionKey = lead.data?.session.key ?? "";
  const tx = useQuery<LeadTranscript>({
    queryKey: ["/api/lead/transcript", sessionKey],
    queryFn: () => api<LeadTranscript>("/api/lead/transcript"),
    staleTime: 30_000,
  });
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const refresh = () =>
    qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/lead") });
  const send = useMutation({
    mutationFn: (t: string) => api<{ message: LeadMessage; said: string }>("/api/lead/messages", { method: "POST", body: { text: t } }),
    onSuccess: (r) => {
      setText("");
      pinned.current = true;
      if (r.message.state === "queued") toast(r.said);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const drop = useMutation({
    mutationFn: (id: string) => api(`/api/lead/messages/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });

  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  // Grow the box with what's typed, up to a few lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text is the trigger: the effect measures the box after each change to it
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const l = lead.data;
  // A conversation read before a switch isn't the one Radar is in now: don't show it under the new harness.
  const current = !l || !tx.data || tx.data.session.key === l.session.key;
  const items = current ? (tx.data?.items ?? []) : [];
  const readable = Boolean(l ? l.session.readable : tx.data?.session.readable);
  // Messages from here that aren't in the conversation yet (all of them, when it can't be read).
  const pending = (l?.messages ?? []).filter(
    (m) => m.state !== "dropped" && !m.seen && (m.state === "queued" || !readable || Date.now() - (m.typedAt ?? 0) < 10 * 60_000),
  );
  const lastTool = [...items].reverse().find((i) => i.kind === "tool");
  const working = l?.status.state === "working";

  // Stay at the bottom as the conversation grows, unless you've scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (text.trim() && !send.isPending) send.mutate(text);
    }
  };

  return (
    <section aria-label="Talk to Radar" className={cn("flex min-h-0 flex-col rounded-xl border bg-card", className)}>
      <header className="flex flex-col gap-1 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <img src="/logo.svg" alt="" className="size-5" />
          <span className="font-heading text-heading">Radar</span>
          {l ? (
            <Tip label={l.status.says}>
              <span className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.7rem] text-muted-foreground">
                <StateDot state={l.status.state} />
                {STATE_LABEL[l.status.state]}
              </span>
            </Tip>
          ) : null}
          {l?.status.queued ? (
            <span className="shrink-0 whitespace-nowrap rounded-full border border-[var(--color-status-waiting)] px-2 py-0.5 font-mono text-[0.68rem] text-heading">
              {l.status.queued} queued
            </span>
          ) : null}
          <span className="ml-auto" />
          {/* The harness is in the path line below too: on a phone, the header keeps to Radar's state. */}
          {l?.session.label ? (
            <Tip label={l.session.route ? `Radar runs on ${l.session.route}` : `Radar runs on ${l.session.label}`}>
              <span className="hidden truncate font-mono text-[0.68rem] text-muted-foreground sm:inline">{l.session.label}</span>
            </Tip>
          ) : null}
          {actions}
        </div>
        {l ? <PathLine lead={l} /> : null}
      </header>

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className={cn("min-h-0 flex-1 overflow-y-auto px-3 py-3", compact ? "max-h-[50vh]" : "")}
      >
        {l?.status.state === "no-tab" ? (
          <div className="mb-3 rounded-lg border border-warning/50 bg-warning/5 px-3 py-2 text-[0.8rem]">
            <div className="font-medium text-heading">No Radar tab is open</div>
            <div className="mt-0.5 text-muted-foreground">
              Start Radar with <code className="font-mono">radar</code> (it opens Radar's workspace with its tab), or{" "}
              <code className="font-mono">radar lead</code> in a terminal. What you send now waits and goes in once it's open.
            </div>
          </div>
        ) : null}
        {l && !readable ? (
          <div className="mb-3 flex gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-[0.8rem] text-muted-foreground">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            <span>{l.session.why}</span>
          </div>
        ) : null}
        {tx.isLoading ? <div className="py-6 text-center text-sm text-muted-foreground">Reading Radar's conversation…</div> : null}
        <ol className="flex flex-col gap-0.5">
          {items.map((i) => {
            switch (i.kind) {
              case "person":
                return <PersonBubble key={i.n} text={i.text} at={i.at} />;
              case "radar":
                return (
                  <li key={i.n} className="py-1.5 pr-4">
                    <Tip label={exact(i.at)} side="left">
                      <div className="text-sm">
                        {i.html ? <Markdown html={i.html} className="text-sm" /> : <div className="whitespace-pre-wrap">{i.text}</div>}
                      </div>
                    </Tip>
                  </li>
                );
              case "tool":
                return <ToolLine key={i.n} item={i} running={working && i === lastTool} />;
              case "note":
                return <NoteLine key={i.n} item={i} />;
              case "failed":
                return (
                  <li
                    key={i.n}
                    className="my-1 flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-[0.8rem]"
                  >
                    <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    {i.text}
                  </li>
                );
              case "compacted":
                return (
                  <li key={i.n} className="my-2 flex items-center gap-2 text-[0.68rem] text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    <ScissorsIcon className="size-3" />
                    conversation compacted
                    <span className="h-px flex-1 bg-border" />
                  </li>
                );
              default:
                return null;
            }
          })}
          {pending.map((m) => (
            <PersonBubble key={m.id} text={m.text} at={m.at} pending>
              <MessageState m={m} readable={readable} onDrop={m.state === "queued" ? () => drop.mutate(m.id) : undefined} />
            </PersonBubble>
          ))}
          {working && readable ? (
            <li className="flex items-center gap-2 px-1.5 py-1 text-[0.72rem] text-muted-foreground">
              <LoaderIcon className="size-3 animate-spin" />
              Radar is working
            </li>
          ) : null}
          {!items.length && !pending.length && !tx.isLoading && readable ? (
            <li className="py-6 text-center text-sm text-muted-foreground">Nothing said yet.</li>
          ) : null}
        </ol>
      </div>

      <form
        className="border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send.mutate(text);
        }}
      >
        <div className="flex items-end gap-2 rounded-lg border bg-background px-2 py-1.5 focus-within:border-ring/70 focus-within:ring-2 focus-within:ring-ring/20">
          <textarea
            ref={box}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            rows={1}
            placeholder="Tell Radar…"
            aria-label="Message to Radar"
            className="max-h-40 min-h-6 flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
          />
          <Tip label="Send (Enter). Shift+Enter: a new line">
            <button
              type="submit"
              disabled={!text.trim() || send.isPending}
              aria-label="Send"
              className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
            >
              {send.isPending ? <LoaderIcon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-4" />}
            </button>
          </Tip>
        </div>
        <div className="mt-1.5 line-clamp-2 text-[0.7rem] text-muted-foreground">{l ? l.status.says : "Looking for Radar's tab…"}</div>
      </form>
    </section>
  );
}
