// Radar's own settings: the everyday ones, grouped and explained behind a "?", the rest under Advanced, and a search
// that finds a setting by what you want it to do ("drafts", "docker"). Changes save as you make them.
import { SearchIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import { type Catalog, SettingsSections } from "@/components/Settings";
import { Input } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { api, R, reloadStyle, useAction, useApi } from "@/lib/api";

export function Settings() {
  const catalog = useApi<Catalog>("/api/settings");
  const cfg = useApi<Record<string, unknown>>(R("config", "config"));
  const [q, setQ] = useState("");
  const save = useAction(async (patch: Record<string, unknown>) => {
    const r = await api(R("config", "config"), { method: "PATCH", body: patch });
    if ("uiStyle" in patch) reloadStyle(); // the theme changes now, not at the next restart
    return r;
  }, "Saved");
  return (
    <>
      <PageHeader
        title="Settings"
        sub="How Radar works for you. The everyday settings are here; the rest are under Advanced. Hover a ? for what a setting does."
      >
        <a href="#/r/config/config/edit" className="text-sm">
          Edit as raw fields
        </a>
      </PageHeader>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-sm">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="Find a setting: drafts, docker, agents…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Find a setting"
          />
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <SparklesIcon className="size-3.5 shrink-0" />
          Or tell the lead what you want ("open PRs as drafts"); it changes the setting and says so.
        </p>
      </div>
      {catalog.isLoading || cfg.isLoading || !catalog.data || !cfg.data ? (
        <Skeleton className="h-[60vh]" />
      ) : (
        <SettingsSections
          catalog={catalog.data}
          scope="config"
          values={cfg.data}
          onSave={(p) => save.mutate(p)}
          busy={save.isPending}
          query={q}
          columns
        />
      )}
    </>
  );
}
