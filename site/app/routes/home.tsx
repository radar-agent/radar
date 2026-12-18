import { HomeLayout } from "fumadocs-ui/layouts/home";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { Checkpoints } from "@/components/checkpoints";
import { HARNESSES, SupportBadge } from "@/components/harness";
import { PlugBoard } from "@/components/plug-board";
import { Replay } from "@/components/replay";
import { ShadowCompare } from "@/components/shadow-compare";
import { baseOptions } from "@/lib/layout.shared";
import { appName, githubUrl, siteUrl, tagline } from "@/lib/shared";
import type { Route } from "./+types/home";

export function meta(_: Route.MetaArgs) {
  const title = `${appName}: ${tagline}`;
  const description =
    "Describe a piece of work once, as steps and the decisions between them. Radar gives each step to an AI agent, a script or a person, follows it through, and brings you the calls you choose to keep. Open source, on your own computer, on Claude Code, Codex, pi or Grok Build.";
  return [
    { title },
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:image", content: `${siteUrl}/og/docs/image.png` },
    { name: "twitter:card", content: "summary_large_image" },
    { tagName: "link", rel: "canonical", href: `${siteUrl}/` },
  ];
}

const INSTALL = "npm install -g radar-agent";

function CopyCommand() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(INSTALL).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="group flex w-full max-w-md items-center justify-between gap-4 rounded-lg border border-radar-line bg-radar-ink/80 px-4 py-3 text-left font-mono text-sm text-radar-mist backdrop-blur transition-colors hover:border-radar-green/60"
      aria-label={`Copy: ${INSTALL}`}
    >
      <span>
        <span className="text-radar-green select-none">$ </span>
        {INSTALL}
      </span>
      <span className="plot-label text-radar-green/80">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

const SHOTS = [
  {
    tab: "Home",
    src: "home.webp",
    title: "Everything that needs you, on one screen",
    body: "What's waiting on you, each workstream's progress, every agent at work, and Radar to talk to on the side.",
    alt: "Radar's Home page: things waiting on you, workstreams with progress bars, running workers, and a conversation with Radar",
  },
  {
    tab: "Workflows",
    src: "flows.webp",
    title: "Your processes, drawn and measured",
    body: "Each workflow as a graph: how often every step ran, how it turned out, and how close the whole thing gets to the goal you gave it.",
    alt: "The Flow page: workflows drawn as graphs of steps, each with how often it ran and its outcomes, and each workflow's goal",
  },
  {
    tab: "Inbox",
    src: "inbox.webp",
    title: "The calls you kept, with a recommendation",
    body: "A question with its options, costs and Radar's pick; work to sign off; a message to send. Answer in a keystroke.",
    alt: "The inbox: a decision with two options and Radar's pick, plus reviews, a parked task and a proposed rule",
  },
  {
    tab: "Agents",
    src: "fleet.webp",
    title: "Who's doing what, live",
    body: "Every agent with its task, model, tokens and steps, and a timeline of who handed what to whom.",
    alt: "The agents view: worker cards with their models and progress, and lanes showing Radar handing tasks to workers over a day",
  },
  {
    tab: "Plugins",
    src: "plugins.webp",
    title: "New skills, roles and steps, ready or not at a glance",
    body: "Every plugin, whether it's on and ready here, and the first thing to do when it isn't.",
    alt: "The Plugins page: plugins as cards, each with whether it's on and ready, and what it adds",
  },
  {
    tab: "Insights",
    src: "insights.webp",
    title: "Where every token and minute goes",
    body: "Runs, tokens, cache hits, cost and time, by day, role, model and workstream, from a record on your computer of every request and tool call.",
    alt: "The Insights page: totals for runs, tokens, cost and cache hits, an activity heatmap and tokens by day",
  },
] as const;

function Showcase() {
  const [active, setActive] = useState(0);
  const shot = SHOTS[active] ?? SHOTS[0];
  return (
    <section className="bg-radar-deep text-radar-mist">
      <div className="mx-auto w-full max-w-6xl px-6 pt-16 pb-24">
        <p className="plot-label text-radar-green/80">$ radar ui</p>
        <h2 className="mt-3 max-w-3xl font-heading text-3xl font-bold text-[#f3f6f4] md:text-4xl">
          The whole operation, live in your browser
        </h2>
        <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Pages of Radar's web UI">
          {SHOTS.map((s, i) => (
            <button
              key={s.tab}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              className={`rounded-full border px-4 py-1.5 text-sm transition-colors ${
                i === active
                  ? "border-radar-green/70 bg-radar-green/15 text-[#f3f6f4]"
                  : "border-radar-line text-radar-mist/80 hover:border-radar-green/50 hover:text-[#f3f6f4]"
              }`}
            >
              {s.tab}
            </button>
          ))}
        </div>
        <div className="mt-6 flex flex-col gap-2 md:flex-row md:items-end md:justify-between md:gap-8">
          <div className="max-w-3xl">
            <h3 className="font-heading text-xl font-semibold text-[#f3f6f4]">{shot.title}</h3>
            <p className="mt-1 leading-relaxed text-radar-mist/90">{shot.body}</p>
          </div>
          <Link to="/docs/using-radar/web-ui" className="shrink-0 text-sm text-radar-green underline underline-offset-4">
            Tour the web UI
          </Link>
        </div>
        <div className="mt-6 overflow-hidden rounded-xl border border-radar-line bg-radar-ink shadow-2xl shadow-black/60 ring-1 ring-radar-green/10">
          <div className="flex items-center gap-2 border-b border-radar-line px-4 py-2.5">
            <span className="size-2.5 rounded-full bg-radar-line" />
            <span className="size-2.5 rounded-full bg-radar-line" />
            <span className="size-2.5 rounded-full bg-radar-green/70" />
            <span className="plot-label ml-2 text-[#5f6b65]">127.0.0.1:7420 · {shot.tab.toLowerCase()}</span>
          </div>
          <div role="tabpanel" aria-label={shot.tab}>
            {SHOTS.map((s, i) => (
              <img
                key={s.src}
                src={`/screenshots/${s.src}`}
                alt={s.alt}
                className={i === active ? "block w-full" : "hidden"}
                loading={i === 0 ? "eager" : "lazy"}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Workflows that aren't code, each one sentence, and the starter it begins from. */
const GALLERY: { title: string; body: string; steps: string[]; from?: string; href: string }[] = [
  {
    title: "Fix a customer's records",
    body: "A customer writes in; an agent finds the wrong records, another writes a correction and a third checks it; you run it; if the customer saw the mistake, a reply is drafted in your voice for you, or Radar, to send.",
    steps: ["message", "agents", "you", "rule", "agent", "you"],
    href: "#replay",
  },
  {
    title: "Triage what comes in",
    body: "Every report is read first by a cheap agent: a real bug goes to a fix, a question to an answer, noise is closed.",
    steps: ["new task", "agent", "fix or answer"],
    from: "triage",
    href: "/docs/automation/flows#start-from-a-starter",
  },
  {
    title: "The Monday review",
    body: "At nine on Monday an agent looks back at the week and names what's next; the tasks are filed when you say so.",
    steps: ["schedule", "agent", "you", "Radar's command"],
    from: "weekly-review",
    href: "/docs/automation/flows#start-from-a-starter",
  },
  {
    title: "A second opinion",
    body: "Three agents argue for, against, and how others decided, side by side; a fourth weighs them, and you choose.",
    steps: ["question", "3 agents", "agent", "you"],
    from: "second-opinion",
    href: "/docs/automation/flows#start-from-a-starter",
  },
  {
    title: "A release, with your go-ahead",
    body: "Release notes and a last check run together; when both are ready you're asked, and a signal starts whatever comes next.",
    steps: ["version", "2 agents", "rule", "you", "signal"],
    from: "release",
    href: "/docs/automation/flows#start-from-a-starter",
  },
  {
    title: "A bug report becomes a merged fix",
    body: "Radar's own development loop: an agent fixes it, two reviewers on different models check it, and the pull request is followed through checks and comments.",
    steps: ["task", "agent", "review", "pull request"],
    href: "/docs/concepts/how-radar-works",
  },
];

const UNDER: { title: string; body: string; link?: { href: string; text: string } }[] = [
  {
    title: "Plain code where judgement isn't needed",
    body: "The queue, git, scheduling, retrieval and the guardrail are code, not a model. Agents start with about a thousand tokens of context built for their job, and spend the rest on the work.",
  },
  {
    title: "A guardrail on every action",
    body: "Every command and file change an agent makes is checked by plain code before it runs, the same on every tool. Agents can't push, read your keys or change Radar's settings.",
    link: { href: "/docs/concepts/security", text: "Security" },
  },
  {
    title: "Reviewed before you see it",
    body: "Reviewer agents read each change with fresh eyes, on up to two different models, and a verifier checks every problem they report against the code.",
    link: { href: "/docs/automation/review-gate", text: "The review gate" },
  },
  {
    title: "It knows your world",
    body: "Notes and decisions with their evidence, rules learned from how you edit its work (accepted only by you), and what your meetings, Slack and customers say.",
    link: { href: "/docs/using-radar/memory", text: "What Radar remembers" },
  },
  {
    title: "Every step on the record",
    body: "An event log of every change and a ledger of every model request and tool call, on your computer: what any task cost, what an agent was refused, what left your machine.",
    link: { href: "/docs/insights", text: "Insights" },
  },
  {
    title: "A small core, everything else removable",
    body: "Ten modules (workflows, plugins, services, self-improvement and more) plug into named extension points. Take any one out and Radar still builds and runs.",
    link: { href: `${githubUrl}/blob/main/docs/ARCHITECTURE.md`, text: "The architecture" },
  },
];

function Section({
  id,
  kicker,
  title,
  children,
  lede,
}: {
  id?: string;
  kicker: string;
  title: string;
  lede?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mx-auto w-full max-w-6xl scroll-mt-20 px-6 py-16 md:py-20">
      <p className="plot-label text-fd-primary">{kicker}</p>
      <h2 className="mt-3 max-w-3xl font-heading text-3xl font-bold text-fd-foreground md:text-4xl">{title}</h2>
      {lede ? <p className="mt-4 max-w-2xl leading-relaxed text-fd-muted-foreground">{lede}</p> : null}
      <div className="mt-10">{children}</div>
    </section>
  );
}

export default function Home() {
  return (
    <HomeLayout {...baseOptions()}>
      <main className="flex flex-1 flex-col">
        <section className="relative isolate overflow-hidden bg-radar-deep text-radar-mist">
          <img src="/radar-background.jpg" alt="" className="absolute inset-0 -z-10 h-full w-full object-cover object-left-bottom" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-radar-deep/95 via-radar-deep/70 to-radar-deep/30" />
          <div className="absolute inset-x-0 bottom-0 -z-10 h-32 bg-gradient-to-t from-radar-deep to-transparent" />

          <div
            id="replay"
            className="mx-auto grid w-full max-w-6xl gap-12 px-6 pt-16 pb-20 md:pt-24 lg:grid-cols-[1fr_1.05fr] lg:items-start"
          >
            <div className="flex flex-col items-start gap-6 lg:pt-6">
              <div className="flex items-center gap-3">
                <img
                  src="/radar-logo.svg"
                  alt="Radar's logo: round glasses whose lenses are radar scopes"
                  className="size-12 rounded-xl ring-1 ring-radar-line"
                />
                <span className="font-heading text-2xl font-extrabold tracking-tight text-[#f3f6f4]">Radar</span>
                <span className="plot-label ml-1 text-radar-green/80">open source · on your computer</span>
              </div>
              <h1 className="max-w-xl font-heading text-5xl font-extrabold leading-[1.05] tracking-tight text-[#f3f6f4] md:text-6xl">
                {tagline}
              </h1>
              <p className="max-w-xl text-lg leading-relaxed text-[#d5ddd8]">
                Describe a piece of work once: its steps, and the decisions between them. Radar gives each step to an AI agent, a script or
                a person, follows it through, and brings you the calls you choose to keep.
              </p>
              <p className="max-w-xl text-sm leading-relaxed text-radar-mist/80">
                On the right, a recorded run of one workflow. Switch who answers the reply and play it again: same work, less of it waiting
                for you.
              </p>
              <CopyCommand />
              <div className="flex flex-wrap gap-3">
                <Link
                  to="/docs/quickstart"
                  className="rounded-lg bg-radar-green px-5 py-2.5 text-sm font-semibold text-radar-ink transition-colors hover:bg-radar-glow"
                >
                  Quickstart: five minutes
                </Link>
                <Link
                  to="/docs/concepts/how-radar-works"
                  className="rounded-lg border border-radar-line px-5 py-2.5 text-sm font-medium text-[#e1e7e3] transition-colors hover:border-radar-green/60"
                >
                  How it works
                </Link>
                <a
                  href={githubUrl}
                  className="rounded-lg border border-radar-line px-5 py-2.5 text-sm font-medium text-[#e1e7e3] transition-colors hover:border-radar-green/60"
                >
                  GitHub
                </a>
              </div>
            </div>
            <Replay />
          </div>
        </section>

        <section className="border-y border-fd-border bg-fd-card/40">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-8 gap-y-3 px-6 py-5">
            <span className="plot-label text-fd-muted-foreground">Agents run on</span>
            {HARNESSES.map((h) => (
              <Link
                key={h.name}
                to={`/docs/quickstart/${h.slug}`}
                className="flex items-center gap-2 text-sm text-fd-foreground hover:text-fd-primary"
              >
                <span className="font-semibold">{h.label}</span>
                <SupportBadge support={h.support} />
              </Link>
            ))}
            <span className="text-sm text-fd-muted-foreground">macOS · Linux should work · Apache 2.0 · no telemetry</span>
          </div>
        </section>

        <Section
          kicker="Not a chatbot"
          title="Most AI tools answer a question. Radar runs a process."
          lede="A workflow is the shape of how a piece of work gets done: who does each step, what happens when one goes wrong, and where a person says yes. Agents do the steps that need judgement, scripts and rules do the ones that don't, and you sit at the forks you choose. If a tool can reach it, a workflow can run it."
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {GALLERY.map((g) => (
              <a
                key={g.title}
                href={g.href}
                className="group flex flex-col rounded-xl border border-fd-border bg-fd-card p-5 transition-colors hover:border-fd-primary/60"
              >
                <h3 className="font-heading text-lg font-semibold text-fd-foreground group-hover:text-fd-primary">{g.title}</h3>
                <p className="mt-2 flex-1 text-sm leading-relaxed text-fd-muted-foreground">{g.body}</p>
                <div className="mt-4 flex flex-wrap items-center gap-1 text-[0.7rem]">
                  {g.steps
                    .map((x, n) => ({ x, n }))
                    .map(({ x, n }) => (
                      <span key={`${g.title}:${n}`} className="flex items-center gap-1">
                        {n ? <span className="text-fd-muted-foreground">→</span> : null}
                        <span
                          className={
                            x === "you"
                              ? "rounded border border-dashed border-amber-500/70 px-1.5 py-0.5 text-amber-700 dark:text-amber-300"
                              : "rounded border border-fd-border px-1.5 py-0.5 text-fd-muted-foreground"
                          }
                        >
                          {x}
                        </span>
                      </span>
                    ))}
                </div>
                {g.from ? <p className="mt-3 font-mono text-[0.7rem] text-fd-primary">radar flow starters {g.from}</p> : null}
              </a>
            ))}
          </div>
        </Section>

        <div className="border-t border-fd-border bg-fd-card/30">
          <Section
            kicker="You set the shape"
            title="A workflow is a picture of how you want the work done"
            lede="Draw it on the Flow page or describe it to Radar. Change a step and every future run follows it. Every version is kept with who made it and why, and any one can be put back. Begin from a starter, or from a blank page."
          >
            <figure className="overflow-hidden rounded-xl border border-fd-border bg-fd-card shadow-xl shadow-black/20">
              <img
                src="/screenshots/flows-edit.webp"
                alt="The Flow page's editor: a workflow's steps as a graph, the step types on the left, and one step's settings on the right"
                className="w-full"
                loading="lazy"
              />
            </figure>
          </Section>
        </div>

        <Section
          kicker="As much or as little as you want"
          title="Same work. You choose how much of it waits for you."
          lede="Turn it up and Radar runs whole processes end to end. Turn it down and it drafts, and you decide. Either way it stops at the line you drew."
        >
          <Checkpoints />
        </Section>

        <div className="border-t border-fd-border bg-fd-card/30">
          <Section
            kicker="It reaches what you connect"
            title="Everything around the core plugs in"
            lede="AI coding tools, models, where your code lives, the services your team uses, any MCP server, plugins with new skills and steps, more computers. Each connects once, in Radar, and every workflow can use it."
          >
            <PlugBoard />
          </Section>
        </div>

        <Section
          kicker="It gets better on evidence"
          title="Shadow it before you ship it"
          lede="Every step of every workflow has numbers. Replay last week's runs through a new version before it acts, or send it a share of new runs beside the live one; a change Radar made goes back by itself if it breaks a guardrail the old version kept. Radar tunes its own roles the same way: one change at a time, tested on real work, kept only if it does better, and reported to you with the numbers."
        >
          <ShadowCompare />
          <p className="mt-4 text-sm text-fd-muted-foreground">
            Recorded from Radar's development workflow deciding beside its code, then the same decisions replayed against two other limits.{" "}
            <Link to="/docs/automation/improving" className="text-fd-primary underline underline-offset-4">
              Radar improving itself
            </Link>
          </p>
        </Section>

        <div className="border-t border-fd-border bg-radar-deep">
          <Showcase />
        </div>

        <Section kicker="Under the hood" title="Built to be trusted with real work">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {UNDER.map((d) => (
              <div key={d.title} className="rounded-xl border border-fd-border bg-fd-card p-5">
                <div className="mb-3 flex items-center gap-2">
                  <span className="size-2 rounded-full bg-fd-primary shadow-[0_0_10px] shadow-fd-primary/60" />
                  <h3 className="font-heading text-lg font-semibold text-fd-foreground">{d.title}</h3>
                </div>
                <p className="text-sm leading-relaxed text-fd-muted-foreground">
                  {d.body}
                  {d.link ? (
                    <>
                      {" "}
                      <a className="text-fd-primary underline underline-offset-4" href={d.link.href}>
                        {d.link.text}
                      </a>
                      .
                    </>
                  ) : null}
                </p>
              </div>
            ))}
          </div>
        </Section>
        <section className="border-t border-fd-border">
          <div className="mx-auto grid w-full max-w-6xl gap-8 px-6 py-16 md:grid-cols-2">
            <div>
              <p className="plot-label text-fd-primary">For your agent</p>
              <h2 className="mt-3 text-2xl font-bold text-fd-foreground">Point your agent at these docs</h2>
              <p className="mt-3 text-fd-muted-foreground">
                Every page is also Markdown at the same address plus <code className="font-mono text-sm">.md</code>. Ask Claude Code to set
                Radar up and it can follow a page written for it.
              </p>
            </div>
            <ul className="grid gap-2 font-mono text-sm">
              {[
                ["/llms.txt", "every page, for agents"],
                ["/llms-full.txt", "every page in one file"],
                ["/docs/getting-started/agents", "setting Radar up for someone"],
                ["/docs/quickstart.md", "any page, as Markdown"],
              ].map(([href, what]) => (
                <li key={href}>
                  <a
                    href={href}
                    className="flex items-center justify-between gap-4 rounded-lg border border-fd-border bg-fd-card px-4 py-2.5 hover:border-fd-primary/60"
                  >
                    <span className="text-fd-primary">{href}</span>
                    <span className="text-fd-muted-foreground">{what}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <footer className="border-t border-fd-border">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-fd-muted-foreground">
            <span className="flex items-center gap-2">
              <img src="/radar-icon.svg" alt="" className="size-5 rounded" />
              Radar · Apache 2.0 licensed · no telemetry
            </span>
            <span className="flex gap-5">
              <Link to="/docs">Docs</Link>
              <a href={githubUrl}>GitHub</a>
              <Link to="/docs/changelog">Changelog</Link>
              <Link to="/docs/operating/running-radar#security">Security</Link>
            </span>
          </div>
        </footer>
      </main>
    </HomeLayout>
  );
}
