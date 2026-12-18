// <PlugBoard />: what plugs into Radar, around its core. The lists that have a registry in Radar's code (its modules,
// harnesses, git hosts and workflow node types) are read from it by scripts/docs/generate.ts (site/.generated/plugs.json),
// so they can't drift; the rest name what the services, plugins and machines pages describe.
import { asMarkdown } from "fumadocs-core/server";
import { Blocks, Bot, Cpu, GitBranch, Plug, Puzzle, Server, Waypoints } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/cn";
import plugs from "../../.generated/plugs.json";

type Item = { name: string; about?: string };
type Socket = { id: string; title: string; icon: ReactNode; line: string; items: Item[]; href: string };

const CATEGORY: Record<string, string> = {
  triggers: "Start a run",
  work: "Do the work",
  actions: "Act",
  people: "Ask a person",
  control: "Choose and repeat",
  scopes: "Group steps",
  development: "Radar's development loop",
};

const nodeItems: Item[] = Object.entries(
  plugs.nodes.reduce<Record<string, string[]>>((by, n) => {
    (by[n.category] ??= []).push(n.title);
    return by;
  }, {}),
).map(([c, titles]) => ({ name: CATEGORY[c] ?? c, about: titles.join(", ") }));

export const SOCKETS: Socket[] = [
  {
    id: "harnesses",
    title: "AI coding tools",
    icon: <Bot className="size-4" />,
    line: `${plugs.harnesses.length} today; the same guardrails on each`,
    items: plugs.harnesses.map((name) => ({ name })),
    href: "/docs/integrations/multiple-harnesses",
  },
  {
    id: "models",
    title: "Models",
    icon: <Cpu className="size-4" />,
    line: "Any model each tool reaches, with fallbacks",
    items: [
      { name: "Your subscription", about: "a Claude or ChatGPT plan, through its own tool" },
      { name: "An API key", about: "Anthropic, OpenAI, OpenRouter and others" },
      { name: "A model you run", about: "Ollama, LM Studio, llama.cpp or vLLM, on this computer or another" },
    ],
    href: "/docs/concepts/models",
  },
  {
    id: "forges",
    title: "Where your code lives",
    icon: <GitBranch className="size-4" />,
    line: "Pull requests followed through checks and reviews",
    items: plugs.forges.map((name) => ({ name, about: name === "GitLab" ? "pushes branches; you open the merge request" : undefined })),
    href: "/docs/integrations/github",
  },
  {
    id: "services",
    title: "Services and MCP servers",
    icon: <Plug className="size-4" />,
    line: "Read from, act in, and use as workflow steps",
    items: [
      { name: "Slack", about: "direct Radar from your phone; channels it watches" },
      { name: "Intercom", about: "customers' messages in, replies that wait for you" },
      { name: "Google", about: "Drive, Docs, Sheets, Slides and Calendar" },
      { name: "Linear", about: "issues read and moved, as a service and as your tracker" },
      { name: "Any MCP server", about: "signed in once, in Radar; each tool a workflow step" },
    ],
    href: "/docs/integrations/tools-and-services",
  },
  {
    id: "nodes",
    title: "Workflow steps",
    icon: <Waypoints className="size-4" />,
    line: `${plugs.nodes.length} built in, plus every MCP tool and plugin step`,
    items: nodeItems,
    href: "/docs/automation/flows",
  },
  {
    id: "plugins",
    title: "Plugins",
    icon: <Puzzle className="size-4" />,
    line: "Claude Code's format, run on any tool",
    items: [
      { name: "Skills", about: "know-how an agent loads when it needs it" },
      { name: "Roles", about: "new kinds of agent" },
      { name: "Workflow steps", about: "a script the plugin ships, as a step" },
      { name: "Pages and jobs", about: "a page in the web UI; work on a schedule" },
      { name: "Plugins Radar makes", about: "drafted and tested by Radar, added with your yes" },
    ],
    href: "/docs/using-radar/plugins",
  },
  {
    id: "modules",
    title: "Modules",
    icon: <Blocks className="size-4" />,
    line: `${plugs.modules.length} today; take any one out and Radar still runs`,
    items: plugs.modules.map((m) => ({ name: m.id, about: m.doc })),
    href: "/docs/concepts/how-radar-works#a-core-and-modules-you-can-take-out",
  },
  {
    id: "machines",
    title: "Your other computers",
    icon: <Server className="size-4" />,
    line: "Work goes where there's room",
    items: [
      { name: "This computer", about: "the hub: Radar's records, its conductor and your keys" },
      { name: "Worker machines", about: "a Mac mini, a box with a graphics card: each runs agents for the hub" },
    ],
    href: "/docs/scaling/worker-machine",
  },
];

function PlugBoardView() {
  const [open, setOpen] = useState("nodes");
  const s = SOCKETS.find((x) => x.id === open) ?? SOCKETS[0];
  const cell = (x: Socket) => (
    <button
      key={x.id}
      type="button"
      aria-pressed={open === x.id}
      onClick={() => setOpen(x.id)}
      className={cn(
        "group flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
        open === x.id ? "border-fd-primary bg-fd-primary/10" : "border-fd-border bg-fd-card hover:border-fd-primary/50",
      )}
    >
      <span className="flex items-center gap-2 text-sm font-semibold text-fd-foreground">
        <span className={cn("text-fd-muted-foreground", open === x.id && "text-fd-primary")}>{x.icon}</span>
        {x.title}
      </span>
      <span className="text-xs text-fd-muted-foreground">{x.line}</span>
    </button>
  );
  return (
    <div data-capture="plugs" className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {SOCKETS.slice(0, 4).map(cell)}
        <div className="relative col-span-2 flex flex-col items-center justify-center rounded-xl border border-fd-primary/40 bg-fd-primary/5 p-4 text-center sm:col-span-1">
          <span className="absolute inset-2 rounded-lg border border-dashed border-fd-primary/25" aria-hidden />
          <img src="/radar-icon.svg" alt="" className="size-9 rounded-md" />
          <span className="mt-2 font-heading text-sm font-semibold text-fd-foreground">Radar's core</span>
          <span className="text-[0.7rem] text-fd-muted-foreground">tasks, the queue, the guardrail, the record</span>
        </div>
        {SOCKETS.slice(4).map(cell)}
      </div>
      <div className="rounded-xl border border-fd-border bg-fd-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-heading text-base font-semibold text-fd-foreground">
            <span className="text-fd-primary">{s?.icon}</span>
            {s?.title}
          </h3>
          <a href={s?.href} className="text-xs text-fd-primary underline underline-offset-4">
            Read more
          </a>
        </div>
        <ul className="mt-3 space-y-2">
          {s?.items.map((i) => (
            <li key={i.name} className="text-sm">
              <span className="font-medium text-fd-foreground">{i.name}</span>
              {i.about ? <span className="text-fd-muted-foreground">: {i.about}</span> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function plugBoardMarkdown(): string {
  return [
    "**What plugs into Radar:**",
    "",
    ...SOCKETS.map((s) => `- **${s.title}** (${s.line}): ${s.items.map((i) => (i.about ? `${i.name} (${i.about})` : i.name)).join("; ")}.`),
  ].join("\n");
}

export function PlugBoard() {
  return asMarkdown() ? `\n${plugBoardMarkdown()}\n\n` : <PlugBoardView />;
}
