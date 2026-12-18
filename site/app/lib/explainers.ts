// What the explainers and diagrams show, kept apart from how they look: each component renders these as its page's
// Markdown for agents (asMarkdown), so both say the same thing from the same text. Every fact here is checked against
// src/: the commands, the event names, the levels and the services. Change both together.
import { siteUrl } from "./shared";

export type JourneyStage = {
  id: string;
  title: string;
  /** One or two plain sentences: what happens, for someone who has never used a terminal. */
  text: string;
  /** What a person or an agent types for this step, if anything. */
  commands: string[];
  /** The event kinds this step writes to the event log (src/). */
  events: string[];
  /** A word about the events, when they need one. */
  eventsNote?: string;
};

/** One task's life, from docs/site/concepts/how-radar-works.mdx ("From ticket to reviewed work") and the code. */
export const JOURNEY: JourneyStage[] = [
  {
    id: "ask",
    title: "You ask",
    text: "You tell Radar what you want, in its tab or the web UI. It files the work as tasks, and says which task has to wait for which.",
    commands: ['radar new "Add a health endpoint" --repo my-app', 'radar new "Document the endpoint" --repo my-app --blocked-by rd-a1b2c3'],
    events: ["created", "relation_added"],
  },
  {
    id: "ready",
    title: "It becomes ready",
    text: "A task is ready once it's queued and every task blocking it is done. Nobody marks it ready: Radar works it out each time it looks.",
    commands: ["radar ready"],
    events: [],
    eventsNote: "None: whether a task is ready is worked out each time, never stored.",
  },
  {
    id: "start",
    title: "The conductor starts it",
    text: "Within seconds, the conductor (plain code, no AI) claims the task, lends it a working copy of your code from a fixed pool, picks the AI model for its role and starts an agent on it.",
    commands: ["radar conductor"],
    events: ["claimed", "slot_leased"],
  },
  {
    id: "work",
    title: "The agent works",
    text: "The agent reads the brief, changes code in its copy, runs the tests and commits on the task's own branch. The guardrail checks each action before it runs; a refused one is logged, and the agent is told why.",
    commands: ["radar hook pre-tool --harness claude"],
    events: ["tool_denied"],
    eventsNote: "Only when the guardrail refuses an action.",
  },
  {
    id: "handback",
    title: "It hands back",
    text: "The agent finishes with radar done and a handoff: what it did, and what's left. Its working copy goes back to the pool for the next task.",
    commands: ['radar done rd-a1b2c3 --handoff "Added GET /health. Tests pass."'],
    events: ["handback_pending", "released", "slot_released"],
  },
  {
    id: "gate",
    title: "The review gate checks it",
    text: "Two reviewers read the change with fresh eyes, and a verifier checks each problem they report against the code. A real correctness or security problem goes back to the agent as another round; the rest is advice in the handoff.",
    commands: [],
    events: ["gate"],
    eventsNote: "Its status says what came of it: pass, or blocked with the findings.",
  },
  {
    id: "ship",
    title: "It reaches you",
    text: "Radar pushes the branch and opens a pull request, then follows it: a failing check, a conflict or a review comment comes back as a round of work. You merge it; Radar never merges. Work set to stay local lands on a local branch instead.",
    commands: ["radar pr list", "radar land rd-a1b2c3"],
    events: ["pr_created", "pr_round", "pr_closed", "pr_base_build"],
  },
  {
    id: "next",
    title: "The next task starts",
    text: "The finished task was the only thing the docs task waited for. Now the docs task is ready, and the conductor starts it the same way.",
    commands: [],
    events: ["status", "claimed"],
  },
];

export type Level = {
  n: number;
  name: string;
  built: boolean;
  /** What the level means, in a line. */
  gist: string;
  /** When the workstream runs out of work: what Radar does by itself, and what waits for you. */
  radar: string[];
  you: string[];
  note?: string;
};

/** Autonomy, from src/tasks/autonomy.ts, src/tasks/drive.ts and src/tasks/planpass.ts. */
export const LEVELS: Level[] = [
  {
    n: 0,
    name: "off",
    built: true,
    gist: "Only you queue this workstream's work.",
    radar: [
      "Puts a line on the workstream's page saying it has nothing to do. Nothing wakes anyone.",
      "Anything Radar files here becomes a proposal: it waits in the backlog, labelled proposed.",
    ],
    you: ["Decide what comes next, and queue it yourself.", "Accept or drop Radar's proposals."],
  },
  {
    n: 1,
    name: "ask",
    built: true,
    gist: "Radar plans and queues, and each batch waits for your yes.",
    radar: ["Plans the next batch once you say so, and files the tasks.", "Puts the whole batch in your inbox as one question."],
    you: [
      "Answer “Should Radar plan its next batch?” in your inbox.",
      "Say yes to each batch before any of it starts. No sends it back to Radar to rework.",
    ],
  },
  {
    n: 2,
    name: "queue",
    built: true,
    gist: "Radar queues the work it plans, and it starts on its own.",
    radar: [
      "Hears the workstream ran dry, plans the next batch and queues it.",
      "Each task starts as soon as the tasks it waits for are done.",
    ],
    you: ["Nothing, unless you want to look. You can hold the workstream, or lower its level, at any time."],
    note: "Radar is one long conversation. While it's busy with you or at a usage limit, the workstream waits for it.",
  },
  {
    n: 3,
    name: "plan",
    built: true,
    gist: "As queue, and a workstream that runs dry plans its own next batch.",
    radar: [
      "After 10 minutes with nothing ready or running, the conductor files a plan pass: a short, read-only task on the stream-planner role.",
      "The plan pass picks up to six items (tasks from the backlog, proposals to accept, new tasks toward the goal) and says what waits for what.",
      "The conductor checks the batch and queues it. A bad batch is refused with every problem listed, and the planner fixes it.",
    ],
    you: [
      "Nothing. Radar hears what was queued with its next news.",
      "Give the workstream a goal or a milestone, so the plan pass has something to plan toward.",
    ],
    note: "A workstream with nothing to plan from (no backlog, proposals, goal or milestone) goes to Radar instead, as at queue.",
  },
  {
    n: 4,
    name: "drive",
    built: false,
    gist: "Milestone to milestone toward the workstream's goal. Not built yet.",
    radar: [],
    you: [],
  },
];

/** The default level, and the highest that may be set (src/tasks/autonomy.ts: BUILT, config autonomy). */
export const DEFAULT_LEVEL = 3;
export const BUILT_LEVEL = 3;

export const levelText = (n: number) => `${n} (${LEVELS[n]?.name ?? "?"})`;

/** The refusals, word for word as setAutonomy says them. */
export const notBuilt = (n: number) =>
  `radar: autonomy ${levelText(n)} isn't built yet (drive comes next: docs/plans/driving.md); the highest today is ${levelText(BUILT_LEVEL)}`;
export const aboveCeiling = (n: number, max: number, stream: string) =>
  `radar: autonomy ${levelText(n)} is above stream ${stream}'s ceiling (${max}): only the person raises it (radar stream set ${stream} --autonomy-max N)`;

export type Flow = {
  id: string;
  name: string;
  /** What it is, in a few words. */
  what: string;
  out: string[];
  in?: string[];
  /** What waits for the person's OK before it goes. */
  waits?: string[];
  /** What's masked before a model reads it. */
  masked?: string[];
};

/** Where data goes, from docs/site/concepts/security.mdx, src/services/, src/harness/ and CHANGELOG.md. */
export const MACHINE = {
  name: "Your machine",
  parts: [
    { name: "Database", where: "~/.radar/radar.db", what: "tasks, memory, rules and settings" },
    { name: "Event log", where: "in the database", what: "everything that happened, in order, and who did it" },
    {
      name: "Usage ledger",
      where: "in the database",
      what: "every model request and tool call, as numbers; prompts stay in the agent tool's own transcript",
    },
    { name: "Vault", where: "your keychain, or a file only you can read", what: "your keys; agents never see them" },
  ],
} as const;

export const FLOWS: Record<string, Flow> = {
  cloud: {
    id: "cloud",
    name: "Model provider",
    what: "Anthropic, OpenAI, OpenRouter and others, through the connection you chose",
    out: [
      "Each agent's requests to its model: the brief, the code and files it reads, and command output.",
      "The Models page says whether each model's provider may train on it, and one switch refuses every model that may.",
    ],
    in: ["The model's answers."],
  },
  local: {
    id: "local",
    name: "Local model",
    what: "Ollama, LM Studio, llama.cpp or vLLM, on a server you run",
    out: ["Nothing leaves: the agent's requests go to the server you run."],
  },
  git: {
    id: "git",
    name: "Git host",
    what: "GitHub, Forgejo or Gitea",
    out: [
      "A task's branch once it passes review, and its pull request: title, description and replies.",
      "Radar's own ids (rd-…) are refused in anything sent there.",
    ],
    in: [
      "Checks, conflicts and review comments, which come back as rounds of work.",
      "Only comments from the repo's owner, members and collaborators (and apps installed on it) become work.",
    ],
  },
  slack: {
    id: "slack",
    name: "Slack",
    what: "Radar as its own Slack app, writing as itself, never as you",
    in: ["Your DMs to Radar (your direction), other people's DMs and mentions (requests Radar weighs), and channels you ask it to watch."],
    out: ["A DM to you goes at once."],
    waits: ["A reply or a post other people will read waits in your inbox, under Messages."],
  },
  intercom: {
    id: "intercom",
    name: "Intercom",
    what: "your customers' conversations with your team",
    in: ["Customers' new messages, triaged into proposals only on models known not to train on what they're sent."],
    masked: ["Emails, phone numbers and card numbers, before any model reads them.", "Customers are named by their Intercom id."],
    out: ["An internal note your team reads goes at once."],
    waits: ["A reply to a customer appears as you, so it always waits for your OK."],
  },
  google: {
    id: "google",
    name: "Google",
    what: "Drive, Docs, Sheets, Slides and Calendar, with your access",
    in: ["Files and meeting notes Radar reads, with your access."],
    out: ["Edits and new files Radar makes, each recorded."],
    waits: ["Sharing a file or inviting guests emails other people, so it waits for your OK."],
  },
  linear: {
    id: "linear",
    name: "Linear",
    what: "issues and projects, through Linear's own MCP server",
    in: ["Issues, projects and comments Radar reads."],
    out: ["Changes Radar makes, each recorded. Only Radar gets Linear, never workers, and you can make it read-only."],
  },
};

export const NO_TELEMETRY = "Radar itself sends none of your data anywhere: no telemetry.";
/** The fit module's daily read of public model data (src/fit/sources/). */
export const PUBLIC_DATA_NOTE =
  "Once a day Radar downloads public lists of AI models and their benchmark scores (Epoch AI, OpenRouter, models.dev); those requests carry nothing of yours.";
export const INSTALLS_NOTE = "Installing a repo's dependencies in a working copy reaches your package registry, as it would for you.";

// The Markdown each explainer becomes for agents (asMarkdown in its component).

const code = (s: string) => `\`${s}\``;

export function journeyMarkdown(): string {
  return [
    "**One task's life, step by step:**",
    "",
    ...JOURNEY.map((s, i) => {
      const parts = [`${i + 1}. **${s.title}.** ${s.text}`];
      if (s.commands.length) parts.push(`Command: ${s.commands.map(code).join(", ")}.`);
      if (s.events.length) parts.push(`Events: ${s.events.map(code).join(", ")}.${s.eventsNote ? ` ${s.eventsNote}` : ""}`);
      else parts.push(`Events: ${(s.eventsNote ?? "none.").replace(/^None: /, "none, since ")}`);
      return parts.join(" ");
    }),
  ].join("\n");
}

export function autonomyMarkdown(stream = "catalog"): string {
  const rows = LEVELS.map((l) => {
    const by = l.built ? l.radar.join(" ") : "Not built yet: setting it is refused.";
    const you = l.built ? l.you.join(" ") : "";
    return `| ${l.n} | \`${l.name}\`${l.n === DEFAULT_LEVEL ? " (default)" : ""} | ${by} | ${you} |`;
  });
  return [
    "**When a workstream runs out of work, at each autonomy level:**",
    "",
    "| Level | Name | Radar does by itself | Waits for you |",
    "|---|---|---|---|",
    ...rows,
    "",
    `You set the ceiling; Radar can't set a level above it. Above the ceiling: \`${aboveCeiling(3, 2, stream)}\`. Level 4: \`${notBuilt(4)}\``,
  ].join("\n");
}

export function dataFlowMarkdown(): string {
  const flow = (f: Flow) => {
    const bits = [`- **${f.name}** (${f.what}).`];
    if (f.in?.length) bits.push(`In: ${f.in.join(" ")}`);
    bits.push(`Out: ${f.out.join(" ")}`);
    if (f.masked?.length) bits.push(`Masked first: ${f.masked.join(" ")}`);
    if (f.waits?.length) bits.push(`Waits for your OK: ${f.waits.join(" ")}`);
    return bits.join(" ");
  };
  return [
    "**Where your data goes.**",
    "",
    `On ${MACHINE.name.toLowerCase()}: ${MACHINE.parts.map((p) => `the ${p.name.toLowerCase()} (${p.where}: ${p.what})`).join("; ")}.`,
    "",
    "What can leave it, each only once you set it up:",
    "",
    ...[FLOWS.cloud, FLOWS.local, FLOWS.git, FLOWS.slack, FLOWS.intercom, FLOWS.google, FLOWS.linear].map((f) => flow(f as Flow)),
    "",
    `${NO_TELEMETRY} ${PUBLIC_DATA_NOTE} ${INSTALLS_NOTE}`,
  ].join("\n");
}

export type AnnotatedNote = { x: number; y: number; title: string; body: string };

export function annotatedMarkdown(o: { src: string; alt: string; caption?: string; notes: AnnotatedNote[] }) {
  return [
    `![${o.alt}](${siteUrl}/screenshots/${o.src})`,
    ...(o.caption ? ["", `*${o.caption}*`] : []),
    "",
    ...o.notes.map((n, i) => `${i + 1}. **${n.title}**: ${n.body}`),
  ].join("\n");
}

// <Flow>: a path through Radar, declared in the page as plain literals.

export type FlowTone = "ok" | "deny" | "wait" | "neutral";
export type FlowNode = { label: string; body?: string; code?: string; tone?: FlowTone };
/** A step: one node, or `items` side by side (several things that each go the same way). `out` is a way off the path
 *  at this step; `zone` starts a new place (this machine, your git host) from this step on. */
export type FlowStep = FlowNode & { zone?: string; items?: FlowNode[]; out?: FlowNode };
export type FlowProps = { title?: string; steps: FlowStep[]; exits?: FlowNode[]; exitsLabel?: string };

const nodeText = (n: FlowNode) => `**${n.label}**${n.body ? `: ${n.body}` : ""}${n.code ? ` (${code(n.code)})` : ""}`;

export function flowMarkdown(o: FlowProps): string {
  const lines: string[] = [];
  if (o.title) lines.push(`**${o.title}:**`, "");
  o.steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.zone ? `*${s.zone}:* ` : ""}${nodeText(s)}`);
    for (const it of s.items ?? []) lines.push(`   - ${nodeText(it)}`);
    if (s.out) lines.push(`   - Off the path: ${nodeText(s.out)}`);
  });
  if (o.exits?.length) {
    lines.push("", `${o.exitsLabel ?? "Then one of"}:`, "");
    for (const e of o.exits) lines.push(`- ${nodeText(e)}`);
  }
  return lines.join("\n");
}

// <StreamShares>: how a workstream's reserve and General split this machine's workers and a repo's checkouts.

export type SharesProps = { stream: string; workers: number; reserve: number; repo: string; checkouts: number; reserved: number };
export const SHARES_DEFAULTS: SharesProps = { stream: "catalog", workers: 3, reserve: 1, repo: "my-app", checkouts: 2, reserved: 1 };

export function sharesMarkdown(p: SharesProps): string {
  return [
    `**How the \`${p.stream}\` workstream and General share this machine:**`,
    "",
    `- Workers: ${p.workers} on this machine. ${p.reserve} reserved for \`${p.stream}\`, the other ${p.workers - p.reserve} are General's.`,
    `- Checkouts of \`${p.repo}\`: ${p.checkouts}. ${p.reserved} reserved for \`${p.stream}\`, the other ${p.checkouts - p.reserved} General's.`,
    `- Only \`${p.stream}\`'s tickets use its reserve. A \`${p.stream}\` ticket may also take a free General worker when its reserve is busy (up to the stream's cap).`,
    `- When \`${p.stream}\` has nothing ready, its reserve sits idle, unless the stream lends (\`--lend\`): then General's work may borrow it. A borrowed worker finishes its run, and comes back when that run ends.`,
  ].join("\n");
}
