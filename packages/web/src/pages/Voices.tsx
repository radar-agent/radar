import { PenLineIcon, PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { R, useApi, type Voice } from "@/lib/api";
import { href } from "@/lib/router";

export function Voices() {
  const v = useApi<Voice[]>(R("voice"));
  return (
    <>
      <PageHeader
        title="Voices"
        sub={
          <>
            Named writing profiles: a person, a company, a character. Learn one from text with{" "}
            <code className="font-mono text-xs">radar voice learn</code>, describe one, and tune it by handing back drafts you've edited.
          </>
        }
      >
        <Button asChild variant="outline">
          <a href="#/new/voice">
            <PlusIcon /> New voice
          </a>
        </Button>
      </PageHeader>
      {v.isLoading ? (
        <Skeleton className="h-40" />
      ) : v.data?.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {v.data.map((x) => (
            <a
              key={x.name}
              href={href("r", "voice", x.name)}
              className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-foreground no-underline transition-colors hover:border-ring/60"
            >
              <div className="flex items-center gap-2">
                <PenLineIcon className="size-4 text-primary" />
                <span className="font-heading text-heading">{x.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">{x.examples} example(s)</span>
              </div>
              <p className="line-clamp-2 text-sm text-muted-foreground">{(x.description ?? "").split("\n")[0]}</p>
              <div className="flex flex-wrap gap-1">
                {(x.card.traits ?? []).slice(0, 4).map((t) => (
                  <Badge key={t}>{t}</Badge>
                ))}
              </div>
            </a>
          ))}
        </div>
      ) : (
        <Empty icon={<PenLineIcon />} title="No voices yet" />
      )}
    </>
  );
}
