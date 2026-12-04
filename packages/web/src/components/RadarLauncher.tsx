// Radar, reachable from any page: a button in the corner (and ⌘J / Ctrl+J) opens the Radar panel at the side. Esc
// closes it. The home page has the panel inline, so the button stays off there.
import { XIcon } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { RadarPanel, STATE_LABEL, StateDot, useLead } from "./RadarPanel";
import { Kbd } from "./ui/kbd";
import { Tip } from "./ui/tooltip";

export function RadarLauncher({ hidden }: { hidden: boolean }) {
  const [open, setOpen] = useState(false);
  const lead = useLead();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (hidden) setOpen(false);
  }, [hidden]);
  const s = lead.data?.status;
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      {hidden ? null : (
        <Tip
          side="left"
          label={
            <span>
              Talk to Radar{s ? ` · ${STATE_LABEL[s.state]}${s.queued ? ` · ${s.queued} queued` : ""}` : ""} <Kbd>⌘J</Kbd>
            </span>
          }
        >
          <D.Trigger asChild>
            <button
              type="button"
              aria-label="Talk to Radar"
              className="fixed right-4 bottom-4 z-40 flex items-center gap-2 rounded-full border bg-card py-2 pr-3.5 pl-2.5 text-sm text-heading shadow-lg transition-colors hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              <img src="/logo.svg" alt="" className="size-5" />
              <span>Radar</span>
              {s ? <StateDot state={s.state} /> : null}
              {s?.queued ? <span className="font-mono text-[0.68rem] text-muted-foreground">{s.queued}</span> : null}
            </button>
          </D.Trigger>
        </Tip>
      )}
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <D.Content
          aria-describedby={undefined}
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-full flex-col bg-background p-2 shadow-2xl sm:w-[440px] sm:p-3",
            "data-[state=open]:animate-in data-[state=open]:slide-in-from-right-8 data-[state=open]:fade-in-0",
          )}
        >
          <D.Title className="sr-only">Talk to Radar</D.Title>
          <RadarPanel
            className="h-full"
            autoFocus
            actions={
              <D.Close
                aria-label="Close (Esc)"
                className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[0.68rem] text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3" />
                Esc
              </D.Close>
            }
          />
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
