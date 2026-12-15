import {
  ActivityIcon,
  BookOpenIcon,
  CalendarClockIcon,
  ChartColumnIcon,
  CpuIcon,
  DatabaseIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  HouseIcon,
  InboxIcon,
  KanbanIcon,
  LayersIcon,
  type LucideIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  MoonIcon,
  PenLineIcon,
  PlugIcon,
  PuzzleIcon,
  ScaleIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SunIcon,
  UsersRoundIcon,
  WaypointsIcon,
  WorkflowIcon,
} from "lucide-react";
import { type InboxItem, type Meta, type StreamSummary, useApi } from "@/lib/api";
import { type ThemePref, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Kbd } from "./ui/kbd";
import { Tip } from "./ui/tooltip";

export const NAV: { id: string; href: string; label: string; icon: LucideIcon; hint: string }[] = [
  { id: "home", href: "#/", label: "Home", icon: HouseIcon, hint: "The whole system at a glance, and Radar to talk to" },
  { id: "inbox", href: "#/inbox", label: "Inbox", icon: InboxIcon, hint: "Decisions and reviews waiting on you" },
  { id: "board", href: "#/board", label: "Board", icon: KanbanIcon, hint: "Every ticket, by where it stands" },
  { id: "graph", href: "#/graph", label: "Work graph", icon: WorkflowIcon, hint: "Every ticket, what blocks what, and where each stands" },
  { id: "streams", href: "#/streams", label: "Workstreams", icon: LayersIcon, hint: "Groups of tickets with workers set aside for them" },
  { id: "meetings", href: "#/meetings", label: "Meetings", icon: CalendarClockIcon, hint: "What was promised in meetings, and by when" },
  { id: "memory", href: "#/memory", label: "Memory", icon: BookOpenIcon, hint: "Notes, beliefs, decisions; search it all" },
  { id: "rules", href: "#/rules", label: "Rules", icon: ScaleIcon, hint: "How you like things done" },
  { id: "voices", href: "#/voices", label: "Voices", icon: PenLineIcon, hint: "Writing profiles" },
  { id: "prs", href: "#/prs", label: "Pull requests", icon: GitPullRequestIcon, hint: "PRs Radar follows, and which it shepherds" },
  { id: "repos", href: "#/repos", label: "Repos", icon: FolderGit2Icon, hint: "Repos and their checkout pools" },
  {
    id: "roles",
    href: "#/roles",
    label: "Roles",
    icon: UsersRoundIcon,
    hint: "The kinds of agent Radar runs: what each is for, its prompt, skills, tools and models",
  },
  { id: "flow", href: "#/flow", label: "Flow", icon: WaypointsIcon, hint: "How work moves through the stages, and which role runs each" },
  { id: "models", href: "#/models", label: "Models", icon: CpuIcon, hint: "Which model does each kind of work, and the fallbacks" },
  {
    id: "machines",
    href: "#/machines",
    label: "Machines",
    icon: MonitorSmartphoneIcon,
    hint: "Where workers run, and what each machine has",
  },
  { id: "git-hosts", href: "#/git-hosts", label: "Git hosts", icon: GitBranchIcon, hint: "Where your repos' pull requests live" },
  { id: "services", href: "#/services", label: "Services", icon: PlugIcon, hint: "What Radar reads from, and when" },
  {
    id: "plugins",
    href: "#/plugins",
    label: "Plugins",
    icon: PuzzleIcon,
    hint: "What plugins add: skills, roles, pages and jobs; on or off, and ready or not",
  },
  { id: "insights", href: "#/insights", label: "Insights", icon: ChartColumnIcon, hint: "Where the agents' tokens and time go" },
  { id: "activity", href: "#/activity", label: "Activity", icon: ActivityIcon, hint: "How the work is going, and the log" },
  {
    id: "settings",
    href: "#/settings",
    label: "Settings",
    icon: SlidersHorizontalIcon,
    hint: "How Radar works for you, each setting explained",
  },
  { id: "records", href: "#/records", label: "All records", icon: DatabaseIcon, hint: "Everything Radar keeps" },
];

const THEMES: { id: ThemePref; icon: LucideIcon; label: string }[] = [
  { id: "system", icon: MonitorIcon, label: "Follow the system" },
  { id: "light", icon: SunIcon, label: "Light" },
  { id: "dark", icon: MoonIcon, label: "Dark" },
];

export function Sidebar({ active, live, onPalette }: { active: string; live: boolean; onPalette: () => void }) {
  const inbox = useApi<InboxItem[]>("/api/inbox");
  const meta = useApi<Meta>("/api/meta");
  const streams = useApi<StreamSummary[]>("/api/streams");
  // Each stream under Workstreams, once there's one besides General.
  const named = (streams.data ?? []).filter((s) => s.name !== "general");
  const [theme, setTheme] = useTheme();
  const n = inbox.data?.length ?? 0;
  return (
    <aside className="z-10 flex shrink-0 flex-col gap-4 border-b bg-sidebar px-3 py-3 md:sticky md:top-0 md:h-screen md:w-60 md:border-r md:border-b-0 md:py-5">
      <a href="#/" className="flex items-center gap-2.5 px-2 text-heading no-underline">
        <img src="/logo.svg" alt="" className="size-8" />
        <span className="font-heading text-lg font-bold">Radar</span>
        {meta.data && meta.data.profile !== "default" ? (
          <span className="ml-auto font-mono text-[0.65rem] text-muted-foreground">{meta.data.profile}</span>
        ) : null}
      </a>
      <button
        type="button"
        onClick={onPalette}
        className="flex h-9 items-center gap-2 rounded-md border bg-background px-2.5 text-sm text-muted-foreground shadow-xs transition-colors hover:border-ring/60"
      >
        <SearchIcon className="size-4" />
        <span className="flex-1 text-left">Jump to…</span>
        <Kbd>⌘K</Kbd>
      </button>
      <nav className="flex gap-0.5 overflow-x-auto md:flex-col">
        {NAV.map((item) => (
          <a
            key={item.id}
            href={item.href}
            title={item.hint}
            className={cn(
              "group flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground",
              active === item.id && "bg-accent font-medium text-primary hover:bg-accent hover:text-primary",
            )}
          >
            <item.icon className={cn("size-4 text-muted-foreground", active === item.id && "text-primary")} />
            <span>{item.label}</span>
            {item.id === "inbox" && n ? (
              <span className="ml-auto rounded-full bg-primary px-1.5 font-mono text-[0.65rem] leading-5 text-primary-foreground">{n}</span>
            ) : null}
          </a>
        )).flatMap((el, i) =>
          NAV[i]?.id === "streams" && named.length
            ? [
                el,
                ...[...named, ...(streams.data ?? []).filter((s) => s.name === "general")].map((s) => (
                  <a
                    key={`stream:${s.name}`}
                    href={`#/streams/${encodeURIComponent(s.name)}`}
                    title={s.title || s.name}
                    className={cn(
                      "hidden shrink-0 items-center gap-2 rounded-lg py-1 pr-2.5 pl-9 text-[0.8rem] text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground md:flex",
                      active === `stream:${s.name}` && "bg-accent font-medium text-primary hover:bg-accent hover:text-primary",
                    )}
                  >
                    <span className="truncate">{s.name === "general" ? "General" : s.name}</span>
                    {s.running ? (
                      <span className="ml-auto font-mono text-[0.65rem]" title={`${s.running} running`}>
                        {s.running}
                      </span>
                    ) : null}
                  </a>
                )),
              ]
            : [el],
        )}
      </nav>
      <div className="mt-auto hidden items-center gap-2 px-1 md:flex">
        <Tip label={live ? "Live: updates as Radar works" : "Reconnecting…"}>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-2 rounded-full", live ? "bg-primary shadow-[0_0_8px_var(--primary)]" : "bg-border")} />
            {live ? "Live" : "Offline"}
          </span>
        </Tip>
        <div className="ml-auto flex rounded-md border p-0.5">
          {THEMES.map((t) => (
            <Tip key={t.id} label={t.label}>
              <button
                type="button"
                onClick={() => setTheme(t.id)}
                className={cn(
                  "rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground",
                  theme === t.id && "bg-accent text-heading",
                )}
              >
                <t.icon className="size-3.5" />
              </button>
            </Tip>
          ))}
        </div>
      </div>
    </aside>
  );
}
