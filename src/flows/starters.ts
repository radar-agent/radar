// Starter workflows: small, generic documents a person (or Radar) begins from, each showing a few of the language's
// parts. None names a repo, a role or a person: what they need comes from the run, the stage's rules and its inputs.
// \`radar flow starters\` lists them; \`radar flow set <name> --from <starter>\` saves one; the Flow page offers them.

import type { Doc } from "../lib/workflow-doc.ts";

export type Starter = {
  id: string;
  title: string;
  /** What it does, in a sentence or two. */
  about: string;
  /** The parts of the language it shows. */
  shows: string[];
  doc: Doc;
};

export const STARTERS: Starter[] = [
  {
    id: "triage",
    title: "Triage reports, then fix or answer them",
    about:
      "Each task labelled report is read by a research agent first; a bug goes to a coding agent with its severity in the title, a question gets an answer, noise is closed. Its goal counts how many end fixed or answered.",
    shows: ["an event trigger", "an agent that names its result", "a typed output read later", "a goal"],
    doc: {
      radar: "workflow/1",
      title: "A report, triaged, then fixed or answered",
      goal: {
        about: "Reports end fixed or answered, and only real bugs reach a coding agent.",
        metric: { name: "fixed or answered", ends: ["fixed", "answered"], want: "high", target: 0.8 },
      },
      nodes: {
        "on-report": {
          type: "core/event@1",
          params: { event: "radar.ticket.created", where: "'report' in event.data.labels", title: "{event.data.title}", max: 20 },
        },
        triage: {
          type: "core/agent@1",
          after: ["on-report.fired"],
          params: {
            title: "Triage: {run.title}",
            brief:
              "Read the report in task {on-report.event.data.ticket}. Decide whether it's a bug, a question or noise, and for a bug how bad it is: low, high or critical.",
            stage: "research",
            repo: null,
          },
          outcomes: ["bug", "question", "noise"],
          outputs: { severity: { type: "text" } },
        },
        fix: {
          type: "core/agent@1",
          after: ["triage.bug"],
          params: {
            title: "Fix ({triage.severity}): {run.title}",
            brief: "Fix the bug reported in task {on-report.event.data.ticket}, with a test that fails before the fix.",
            stage: "build",
            repo: "{on-report.event.data.repo}",
          },
        },
        answer: {
          type: "core/agent@1",
          after: ["triage.question"],
          params: {
            title: "Answer: {run.title}",
            brief: "Answer the question in task {on-report.event.data.ticket}.",
            stage: "research",
            repo: null,
          },
        },
      },
      ends: {
        fixed: ["fix.done"],
        answered: ["answer.done"],
        closed: ["triage.noise"],
        dropped: ["fix.cancelled", "answer.cancelled"],
        unclear: ["triage.done", "triage.cancelled", "triage.no-output"],
      },
    },
  },
  {
    id: "weekly-review",
    title: "A weekly review, its next steps filed when you say",
    about:
      "Every Monday a research agent looks back over the week and names what's worth doing next; you approve, and each suggestion is filed as a task by Radar's own command, with no model.",
    shows: ["a schedule", "typed outputs (a list)", "an approval in your inbox", "a map over a list", "a Radar command with no model"],
    doc: {
      radar: "workflow/1",
      title: "Every Monday: a look back at last week, and its next steps filed as tasks you approve",
      nodes: {
        monday: { type: "core/schedule@1", params: { every: "monday", at: "09:00", title: "Weekly review" } },
        review: {
          type: "core/agent@1",
          after: ["monday.fired"],
          params: {
            title: "{run.title}",
            brief:
              "Look back over the last seven days of tasks and pull requests (radar list --all, radar pr list --all). Say what shipped, what's stuck and why, and name up to three things most worth doing next, each as a task title.",
            stage: "research",
            repo: null,
          },
          outputs: { summary: { type: "text" }, next: { type: "list<text>" } },
        },
        approve: {
          type: "core/ask@1",
          after: ["review.done"],
          params: {
            question: "File last week's suggested next steps as tasks?",
            why: "{review.summary}",
            options: [
              { outcome: "file", choice: "File them" },
              { outcome: "skip", choice: "Not this week" },
            ],
            recommend: "file",
          },
        },
        file: {
          type: "core/map@1",
          after: ["approve.file"],
          params: { concurrency: 3 },
          inputs: { items: { from: "review.next" } },
          nodes: {
            "new": {
              type: "core/command@1",
              params: { command: "new", args: { brief: "Suggested by the weekly review." } },
              inputs: { title: { expr: "item" } },
            },
          },
          exits: { done: ["new.done"], failed: ["new.failed", "new.timed-out"] },
        },
      },
      ends: {
        filed: ["file.done"],
        skipped: ["approve.skip", "approve.answered"],
        dropped: ["review.cancelled", "review.no-output", "approve.withdrawn", "approve.timed-out", "file.failed"],
      },
    },
  },
  {
    id: "second-opinion",
    title: "A second opinion on a decision",
    about:
      "Three research agents argue a decision side by side (for, against, how others decided); a fourth weighs them and recommends, and you choose.",
    shows: [
      "an input",
      "agents side by side",
      "a join that waits for all of them",
      "coalesce for a side that didn't finish",
      "a decision that's yours",
    ],
    doc: {
      radar: "workflow/1",
      title: "A decision, argued from three sides at once, then a recommendation you choose on",
      inputs: { question: { type: "text", about: "the decision to make, in a sentence" } },
      nodes: {
        start: { type: "core/start@1" },
        pro: {
          type: "core/agent@1",
          after: ["start.fired"],
          params: {
            title: "The case for: {input.question}",
            brief: "Make the strongest honest case for doing this: {input.question}",
            stage: "research",
            repo: null,
          },
          outputs: { case: { type: "text" } },
        },
        con: {
          type: "core/agent@1",
          after: ["start.fired"],
          params: {
            title: "The case against: {input.question}",
            brief: "Make the strongest honest case against doing this, and what it would cost: {input.question}",
            stage: "research",
            repo: null,
          },
          outputs: { case: { type: "text" } },
        },
        prior: {
          type: "core/agent@1",
          after: ["start.fired"],
          params: {
            title: "How others decided: {input.question}",
            brief: "Find how other teams and projects decided the same thing, and how it turned out: {input.question}",
            stage: "research",
            repo: null,
          },
          outputs: { case: { type: "text" } },
        },
        gather: {
          type: "core/compute@1",
          after: [
            "pro.done",
            "pro.cancelled",
            "pro.no-output",
            "con.done",
            "con.cancelled",
            "con.no-output",
            "prior.done",
            "prior.cancelled",
            "prior.no-output",
          ],
          join: "all",
          params: {
            values: {
              pro: { expr: "coalesce(pro.case, 'nothing came back')", type: "text" },
              con: { expr: "coalesce(con.case, 'nothing came back')", type: "text" },
              prior: { expr: "coalesce(prior.case, 'nothing came back')", type: "text" },
            },
          },
        },
        weigh: {
          type: "core/agent@1",
          after: ["gather.done"],
          params: {
            title: "Weigh it up: {input.question}",
            brief:
              "Three agents looked at this decision side by side: {input.question}\n\nThe case for: {gather.pro}\n\nThe case against: {gather.con}\n\nHow others decided: {gather.prior}\n\nWeigh them, and recommend yes or no in a paragraph.",
            stage: "research",
            repo: null,
          },
          outcomes: ["yes", "no"],
          outputs: { why: { type: "text" } },
        },
        decide: {
          type: "core/ask@1",
          after: ["weigh.yes", "weigh.no"],
          params: {
            question: "{input.question}",
            why: "Radar recommends {weigh.outcome}: {weigh.why}",
            options: [
              { outcome: "yes", choice: "Yes, do it" },
              { outcome: "no", choice: "No" },
            ],
          },
        },
      },
      ends: {
        yes: ["decide.yes"],
        no: ["decide.no", "decide.answered"],
        dropped: ["gather.failed", "weigh.done", "weigh.cancelled", "weigh.no-output", "decide.withdrawn", "decide.timed-out"],
      },
    },
  },
  {
    id: "release",
    title: "A release, with your go-ahead",
    about:
      "Release notes and a last check run side by side; when both are ready you're asked to release, and a released signal goes out for other workflows to start on.",
    shows: ["an input", "work side by side", "a rule that combines outcomes", "an approval", "a signal for other workflows"],
    doc: {
      radar: "workflow/1",
      title: "A release: notes and a last check side by side, your go-ahead, then a signal other workflows can start on",
      inputs: { version: { type: "text", about: "the version to release, such as 1.4.0" } },
      nodes: {
        start: { type: "core/start@1" },
        notes: {
          type: "core/agent@1",
          params: {
            title: "Release notes for {input.version}",
            brief:
              "Write the release notes for {input.version} from what changed since the last release: what someone using it will notice, in plain words.",
            stage: "research",
            repo: null,
          },
          outputs: { notes: { type: "text" } },
          after: ["start.fired"],
        },
        check: {
          type: "core/agent@1",
          params: {
            title: "Last check before {input.version}",
            brief:
              "Look for anything that should hold {input.version} back: open bugs marked urgent, failing checks on the main branch, unfinished work it promises. Say ready, or what blocks it.",
            stage: "research",
            repo: null,
          },
          outcomes: ["ready", "blocked"],
          outputs: { findings: { type: "text" } },
          after: ["start.fired"],
        },
        gather: {
          type: "core/compute@1",
          after: [
            "notes.done",
            "notes.cancelled",
            "notes.no-output",
            "check.ready",
            "check.blocked",
            "check.done",
            "check.cancelled",
            "check.no-output",
          ],
          join: "all",
          params: {
            values: {
              ready: { expr: "coalesce(notes.outcome, '') == 'done' and coalesce(check.outcome, '') == 'ready'", type: "bool" },
              notes: { expr: "coalesce(notes.notes, '')", type: "text" },
            },
          },
        },
        ready: {
          type: "core/switch@1",
          after: ["gather.done"],
          params: { cases: [{ outcome: "ready", when: "gather.ready" }], otherwise: "held" },
        },
        go: {
          type: "core/ask@1",
          after: ["ready.ready"],
          params: {
            question: "Release {input.version}?",
            why: "{gather.notes}",
            options: [
              { outcome: "release", choice: "Release it" },
              { outcome: "hold", choice: "Hold it" },
            ],
            recommend: "release",
          },
        },
        released: {
          type: "core/emit@1",
          after: ["go.release"],
          params: { signal: "released" },
          inputs: { version: { expr: "input.version" } },
        },
      },
      ends: {
        released: ["released.done"],
        held: ["ready.held", "go.hold", "go.answered", "go.withdrawn", "go.timed-out"],
        dropped: ["gather.failed"],
      },
    },
  },
];

export const starter = (id: string): Starter | null => STARTERS.find((s) => s.id === id) ?? null;
