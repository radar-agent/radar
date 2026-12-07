// While new PRs default to only watched, a banner says so where it can't be missed: who switched it and when, what it
// leaves undone, and the switch back. On Home and the Pull requests page; a choice that stops work shouldn't outlast
// the reason for it unseen.
import { EyeIcon, PlayIcon } from "lucide-react";
import { heldBy } from "@/components/HoldBanner";
import { Button } from "@/components/ui/button";
import { api, R, useAction, type WatchOnly } from "@/lib/api";
import { agoText, cn, plural, when } from "@/lib/utils";

export function WatchOnlyBanner({ w, link, className }: { w: WatchOnly; link?: boolean; className?: string }) {
  const on = useAction(
    () => api(R("config", "config"), { method: "PATCH", body: { prShepherd: "on" } }),
    () => "New PRs will be shepherded",
  );
  return (
    <section
      aria-label="New PRs are only watched"
      className={cn(
        "flex flex-col gap-2 rounded-lg border-2 border-warning/70 bg-warning/10 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span className="mt-0.5 flex shrink-0 items-center gap-1 rounded bg-warning px-1.5 py-0.5 font-mono text-xs font-semibold tracking-wider text-white">
          <EyeIcon className="size-3" />
          WATCHING
        </span>
        <div className="min-w-0 text-sm">
          <div className="font-medium text-heading">
            {link ? (
              <a href="#/prs" className="text-heading">
                New pull requests
              </a>
            ) : (
              "New pull requests"
            )}{" "}
            are only watched: Radar spends nothing on them
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {w.at ? `by ${heldBy(w.by)} · since ${when(w.at)} (${agoText(w.at)})` : "set in config.json"}
            {" · existing PRs keep their own switch"}
          </div>
          {w.idle ? (
            <div className="mt-0.5 text-xs font-medium text-warning">
              {plural(w.idle, "of Radar's PRs needs", "of Radar's PRs need")} work and {w.idle === 1 ? "gets" : "get"} no rounds
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
        <Button size="sm" variant="outline" disabled={on.isPending} onClick={() => on.mutate()}>
          <PlayIcon />
          Shepherd new PRs
        </Button>
        <code className="text-[0.68rem] text-muted-foreground">radar patch config config --prShepherd on</code>
      </div>
    </section>
  );
}
