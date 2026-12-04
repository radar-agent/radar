import { CornerDownLeftIcon, FileTextIcon, PlusIcon, SearchIcon, TicketIcon } from "lucide-react";
import { useState } from "react";
import { type InboxItem, useApi } from "@/lib/api";
import { href, navigate } from "@/lib/router";
import { NAV } from "./Sidebar";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "./ui/command";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [q, setQ] = useState("");
  const inbox = useApi<InboxItem[]>(open ? "/api/inbox" : null);
  const go = (to: string) => {
    onOpenChange(false);
    setQ("");
    navigate(to);
  };
  const ticketish = /^[a-z]{1,4}-[a-z0-9]{3,}$/i.test(q.trim());
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="overflow-hidden p-0 sm:max-w-xl" close={false}>
        <DialogTitle className="sr-only">Jump to</DialogTitle>
        <Command loop>
          <CommandInput placeholder="Go anywhere, search memory, open a ticket…" value={q} onValueChange={setQ} />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {q.trim() ? (
              <CommandGroup heading="Search">
                <CommandItem value={`search ${q}`} onSelect={() => go(`/memory?q=${encodeURIComponent(q.trim())}`)}>
                  <SearchIcon /> Search everything Radar knows for “{q.trim()}”
                  <CornerDownLeftIcon className="ml-auto" />
                </CommandItem>
                {ticketish ? (
                  <CommandItem value={`ticket ${q}`} onSelect={() => go(href("ticket", q.trim()))}>
                    <TicketIcon /> Open ticket {q.trim()}
                  </CommandItem>
                ) : null}
              </CommandGroup>
            ) : null}
            {inbox.data?.length ? (
              <CommandGroup heading="Waiting on you">
                {inbox.data.slice(0, 8).map((it) => (
                  <CommandItem
                    key={`${it.kind}:${it.id}`}
                    value={`inbox ${it.title} ${it.id}`}
                    onSelect={() => go(`/?item=${encodeURIComponent(`${it.kind}:${it.id}`)}`)}
                  >
                    <FileTextIcon /> <span className="truncate">{it.title}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            <CommandGroup heading="Go to">
              {NAV.map((n) => (
                <CommandItem key={n.id} value={`go ${n.label} ${n.hint}`} onSelect={() => go(n.href)}>
                  <n.icon /> {n.label} <span className="ml-auto truncate text-xs text-muted-foreground">{n.hint}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Create">
              {[
                ["ticket", "New ticket"],
                ["note", "New note"],
                ["rule", "New rule"],
                ["voice", "New voice"],
                ["repo", "Add a repo"],
              ].map(([res, label]) => (
                <CommandItem key={res} value={`create ${label}`} onSelect={() => go(href("new", res as string))}>
                  <PlusIcon /> {label}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
