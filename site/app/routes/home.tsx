import { HomeLayout } from "fumadocs-ui/layouts/home";
import { useState } from "react";
import { Link } from "react-router";
import { FourIdeas } from "@/components/four-ideas";
import { HARNESSES, SupportBadge } from "@/components/harness";
import { baseOptions } from "@/lib/layout.shared";
import { appName, githubUrl, siteUrl, tagline } from "@/lib/shared";
import type { Route } from "./+types/home";

export function meta(_: Route.MetaArgs) {
  const title = `${appName}: ${tagline}`;
  const description =
    "Radar organizes your projects into work that AI agents move forward. You choose where a person decides; agents on Claude Code, Codex, pi or Grok Build plan, build, review and follow through everywhere else. It learns your world as it goes, and records every step on your machine.";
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

const RUN = [
  ["$ radar demo", "cmd"],
  ["Set up a demo project with a bug in it:", ""],
  ["  ticket rd-r5hrhn   Fix the failing test", ""],
  ["  ticket rd-yjxo4p   Document the fix   (blocked until the fix is done)", "dim"],
  ["", ""],
  ["$ radar", "cmd"],
  ["starting a coder on claude in pool.noindex/demo/slot-1 (804 tokens of starting context, headless)", "dim"],
  ["▸ Bash npm test 2>&1 | tail -20", "step"],
  ["▸ Read sum.js", "step"],
  ["▸ Edit sum.js", "step"],
  ['▸ Bash radar done rd-r5hrhn --handoff "Bug was in sum.js:3: returned a - b instead of a + b."', "step"],
  ["The ticket is fixed, and `npm test` now passes (1 pass, 0 fail).", ""],
  ["agent exited with 0  (15 s, $0.08)", "ok"],
] as const;

function Transcript() {
  return (
    <div className="overflow-hidden rounded-xl border border-radar-line bg-radar-ink shadow-2xl shadow-black/40">
      <div className="flex items-center gap-2 border-b border-radar-line px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-radar-line" />
        <span className="size-2.5 rounded-full bg-radar-line" />
        <span className="size-2.5 rounded-full bg-radar-green/70" />
        <span className="plot-label ml-2 text-[#5f6b65]">rd-r5hrhn · a real run</span>
      </div>
      <pre className="whitespace-pre-wrap break-words p-5 font-mono text-[0.8rem] leading-relaxed">
        {RUN.map(([line, kind]) => (
          <div
            key={line || "blank"}
            className={
              kind === "cmd"
                ? "text-[#f3f6f4]"
                : kind === "step"
                  ? "text-radar-glow/90"
                  : kind === "ok"
                    ? "text-radar-green"
                    : kind === "dim"
                      ? "text-[#6b7771]"
                      : "text-radar-mist"
            }
          >
            {line || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}

const SHOTS = [
  {
    tab: "Home",
    src: "home.webp",
    title: "Everything that needs you, on one screen",
    body: "What's waiting on you, each workstream's progress, every worker running right now, and Radar to talk to on the side.",
    alt: "Radar's Home page: nine things waiting, three workstreams with progress bars, six running workers, and a conversation with Radar",
  },
  {
    tab: "Workstreams",
    src: "stream.webp",
    title: "A goal, a team and a work graph",
    body: "Each workstream has its own goal, milestone and reserved workers. Radar leads it; the graph shows what blocks what and what's running.",
    alt: "A workstream page: its goal and milestone, ticket counts, the team by role, and the work graph with a chain of blocked tickets",
  },
  {
    tab: "Inbox",
    src: "inbox.webp",
    title: "Decisions come to you with a recommendation",
    body: "Only what needs a person reaches you: a question with options, costs and Radar's pick, a review, a rule it learned. Answer in a keystroke.",
    alt: "The inbox: a decision with two options and Radar's pick, plus reviews, a parked ticket and a proposed rule",
  },
  {
    tab: "Agents",
    src: "fleet.webp",
    title: "Who's doing what, live",
    body: "Every agent with its ticket, model, tokens and steps, and a timeline of who handed what to whom.",
    alt: "The agents view: five worker cards with their models and progress, and lanes showing Radar handing tickets to workers over a day",
  },
  {
    tab: "Insights",
    src: "insights.webp",
    title: "Where every token and minute goes",
    body: "Runs, tokens, cache hits, cost and time, by day, role, model and workstream, from a local ledger of every request and tool call. Click any number to go deeper, down to one request.",
    alt: "The Insights page: totals for runs, tokens, cost and cache hits, an eight-week activity heatmap and tokens by day",
  },
  {
    tab: "Machines",
    src: "machines.webp",
    title: "Your other computers take the work",
    body: "A Mac mini in the closet, a GPU box: join them and work goes where there's room, with each machine's health in view.",
    alt: "The Machines page: this machine and a Mac mini, both online, with their CPU, memory, disk and Docker use",
  },
] as const;

function Showcase() {
  const [active, setActive] = useState(0);
  const shot = SHOTS[active] ?? SHOTS[0];
  return (
    <section className="bg-radar-deep text-radar-mist">
      <div className="mx-auto w-full max-w-6xl px-6 pb-24">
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

const DIFFERENT: { title: string; body: string; link?: { href: string; text: string } }[] = [
  {
    title: "Organized, then moving",
    body: "Projects become workstreams, and workstreams become tasks that say what they wait for. A scheduler in plain code starts what’s ready, best first, retries what fails, and parks it for you after three tries instead of looping.",
  },
  {
    title: "Checkpoints where you want them",
    body: "Choose how far each workstream may decide for itself, from asking about every batch to planning its own next work. Merges, and messages to other people, wait for your yes.",
  },
  {
    title: "Reviewed before you see it",
    body: "Reviewer agents read each change with fresh eyes, on up to two different models, and a verifier checks every problem they report against the code. Pull requests are followed through failing checks, conflicts and review threads to merge.",
  },
  {
    title: "It learns your world, and gets better at it",
    body: "Notes and decisions with their evidence, rules learned from how you edit its work (accepted only by you), and what your meetings, Slack and customers say. Its self-improvement (RSI) loop tests models on your real work and, within limits you set, switches to what does as well for less, telling you with the numbers.",
    link: { href: "/docs/automation/improving", text: "Radar improving itself (RSI)" },
  },
  {
    title: "Every step on the record",
    body: "An event log of every change and a ledger of every model request and tool call, on your machine. See what any task cost, what an agent was refused, and what left your computer.",
    link: { href: "/docs/insights", text: "Insights" },
  },
  {
    title: "Any agent, any model, guardrails on all",
    body: "Claude Code, Codex, pi or Grok Build, on a subscription, an API key or a model you run, on this machine or your others, with your MCP servers signed in once in Radar rather than in each tool. Every action an agent takes is checked by plain code before it runs, and every feature beyond the core is a module you can take out.",
    link: { href: `${githubUrl}/blob/main/docs/ARCHITECTURE.md`, text: "The architecture" },
  },
];

export default function Home() {
  return (
    <HomeLayout {...baseOptions()}>
      <main className="flex flex-1 flex-col">
        <section className="relative isolate overflow-hidden bg-radar-deep text-radar-mist">
          <img src="/radar-background.jpg" alt="" className="absolute inset-0 -z-10 h-full w-full object-cover object-left-bottom" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-radar-deep/95 via-radar-deep/55 to-radar-deep/10" />
          <div className="absolute inset-x-0 bottom-0 -z-10 h-32 bg-gradient-to-t from-radar-deep to-transparent" />

          <div className="mx-auto grid w-full max-w-6xl gap-12 px-6 pt-16 pb-20 md:pt-24 lg:grid-cols-[1.05fr_1fr] lg:items-center">
            <div className="flex flex-col items-start gap-6">
              <p className="plot-label text-radar-green/80">4077th pull request unit · status: listening</p>
              <div className="flex items-center gap-4">
                <img
                  src="/radar-logo.svg"
                  alt="Radar's logo: round glasses whose lenses are radar scopes"
                  className="size-20 rounded-2xl ring-1 ring-radar-line"
                />
                <h1 className="font-heading text-6xl font-extrabold tracking-tight text-[#f3f6f4] md:text-7xl">Radar</h1>
              </div>
              <p className="max-w-xl text-2xl leading-snug text-[#e1e7e3] md:text-[1.7rem]">{tagline}</p>
              <p className="max-w-xl text-base leading-relaxed text-radar-mist/90">
                Organize your projects into workstreams and tasks. Choose where a person decides: reviews, merges, anything that goes out to
                other people. Everywhere else, AI agents plan the work, do it, check it and follow it to done, on Claude Code, Codex, pi or
                Grok Build. Radar learns your world as it goes, comes back to you with a recommendation when a decision is yours, and
                records every step so you can see what it did and where your data went.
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
            <Transcript />
          </div>
        </section>

        <FourIdeas />

        <Showcase />

        <section className="border-y border-fd-border bg-fd-card/40">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-8 gap-y-3 px-6 py-5">
            <span className="plot-label text-fd-muted-foreground">Runs on</span>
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
            <span className="text-sm text-fd-muted-foreground">
              macOS · Linux should work · Apache 2.0 · one runtime dependency (TypeBox)
            </span>
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 py-20">
          <p className="plot-label text-fd-primary">Why Radar is different</p>
          <h2 className="mt-3 max-w-3xl text-3xl font-bold text-fd-foreground md:text-4xl">
            You decide what matters and where you sign off. Radar handles the rest.
          </h2>
          <p className="mt-4 max-w-2xl text-fd-muted-foreground">
            Everything that doesn’t need judgment (the queue, git, scheduling, retrieval, the guardrails) is plain code, so agents spend
            their tokens on the work, starting with about a thousand of context built for their job, and you spend yours on the decisions.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {DIFFERENT.map((d) => (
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
        </section>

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
