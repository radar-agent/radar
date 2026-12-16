// Stages: the job a piece of work does in how work moves through Radar (docs/ARCHITECTURE.md, "Stages and
// workflows"). A ticket's stage says what kind of work it is (its own build or research, a PR's rounds, a step-back, a
// plan); the gate's reviewer and verifier, and a module's passes (the ingest module's meeting reading and triage), are
// stages of one-shot runs. Code that treats a kind of work specially asks its stage, never its role: which role runs a
// stage is chosen when it runs (src/tasks/stage-roles.ts), so a role can be swapped without breaking what the stage
// guarantees.
import { point } from "../lib/modules.ts";

/** Where a stage's work goes next, for the map: an outcome, and the stage (or end) it leads to. */
export type StageEdge = { to: string; when: string };

export type Stage = {
  id: string;
  /** What people call it: "PR rounds". */
  title: string;
  /** What it does, in a line. */
  about: string;
  /** The role that runs it when nothing chooses another. */
  role: string;
  /** ticket: a ticket's worker runs it, under a lease, in a checkout; oneshot: a single headless run (runRole). */
  runs: "ticket" | "oneshot";
  /** A hand-back of code from a ticket of this stage goes through the review gate. */
  gated: boolean;
  /** Only a read-only role may run it: binding one that writes is refused, and at run time falls back to `role`. */
  readOnly: boolean;
  /** false: only a role that doesn't commit may run it (it works on a branch that isn't Radar's to change). */
  commits?: false;
  /** What the usage ledger calls its runs (kind: run, round, stepback, gate, oneshot). */
  usage: string;
  /** Runs only on a frontier model, never a small one, whatever its role's routes say. */
  frontier?: boolean;
  /** The kinds of work its tickets are about (src/prs/work-types.ts), whose states a workflow's rules may test:
   *  "ticket" when it doesn't say. */
  work?: string[];
  next: StageEdge[];
};

/** Ends a stage's work can reach that aren't stages: the person's review, the lead's decision, merged and done. */
export const ENDS = { person: "Your review", lead: "Radar decides", done: "Done" } as const;

/** The core's stages. Their ids are what tickets store and what code checks. */
export const STAGE = {
  build: "build",
  research: "research",
  plan: "plan",
  streamPlan: "stream-plan",
  gateReview: "gate-review",
  gateVerify: "gate-verify",
  prRound: "pr-round",
  prReview: "pr-review",
  stepback: "stepback",
} as const;

export const CORE_STAGES: Stage[] = [
  {
    id: STAGE.streamPlan,
    title: "Stream planning",
    about: "A starved stream's next batch of tickets, read from its goal, milestone and backlog (autonomy 3 and up).",
    role: "stream-planner",
    runs: "ticket",
    gated: false,
    readOnly: true,
    usage: "run",
    next: [{ to: STAGE.build, when: "queues and files the stream's next tickets" }],
  },
  {
    id: STAGE.plan,
    title: "Planning",
    about: "A frontier model's spec for a ticket a small model will build: files, steps and size.",
    role: "planner",
    runs: "ticket",
    gated: false,
    readOnly: true,
    usage: "run",
    frontier: true,
    next: [
      { to: STAGE.build, when: "the plan unblocks the ticket it plans" },
      { to: "lead", when: "the brief is wrong: a proposal" },
    ],
  },
  {
    id: STAGE.build,
    title: "Build",
    about: "A ticket's own work in a repo: the change, its tests, its PR's text.",
    role: "coder",
    runs: "ticket",
    gated: true,
    readOnly: false,
    usage: "run",
    next: [
      { to: STAGE.gateReview, when: "hands back a change" },
      { to: "lead", when: "already done, narrower, or a better approach: a proposal" },
    ],
  },
  {
    id: STAGE.research,
    title: "Research and writing",
    about: "A ticket with no repo: research, analysis, a document.",
    role: "researcher",
    runs: "ticket",
    gated: false,
    readOnly: false,
    usage: "run",
    next: [{ to: "person", when: "hands back its findings" }],
  },
  {
    id: STAGE.gateReview,
    title: "Review",
    about: "Two reviewers on different models read the diff against its base, blind to how it was made.",
    role: "code-reviewer",
    runs: "oneshot",
    gated: false,
    readOnly: true,
    usage: "gate",
    next: [{ to: STAGE.gateVerify, when: "each finding" }],
  },
  {
    id: STAGE.gateVerify,
    title: "Verify",
    about: "Checks every finding against the code; only verified correctness or security findings block.",
    role: "verifier",
    runs: "oneshot",
    gated: false,
    readOnly: true,
    usage: "gate",
    next: [
      { to: STAGE.build, when: "blocking findings: another round" },
      { to: STAGE.stepback, when: "not converging" },
      { to: STAGE.prRound, when: "passes: its PR opens" },
      { to: "person", when: "passes: lands locally after your review" },
    ],
  },
  {
    id: STAGE.prRound,
    title: "PR rounds",
    about:
      "A round on an open PR: failing checks, conflicts, review threads. Rounds on Radar's own PR run as the role that built it unless a workflow names one.",
    role: "shepherd",
    runs: "ticket",
    gated: false,
    readOnly: false,
    usage: "round",
    work: ["ticket", "pr"],
    next: [
      { to: STAGE.prRound, when: "findings left: another round" },
      { to: STAGE.stepback, when: "rounds aren't converging" },
      { to: "lead", when: "findings two rounds didn't clear: an ask" },
      { to: "done", when: "merged and its base build is green" },
    ],
  },
  {
    id: STAGE.prReview,
    title: "PR reviews for you",
    about: "A PR asking for your review: Radar drafts the review for you to post.",
    role: "pr-reviewer",
    runs: "ticket",
    gated: false,
    readOnly: false,
    commits: false,
    usage: "round",
    work: ["ticket", "pr"],
    next: [{ to: "person", when: "a drafted review in your inbox" }],
  },
  {
    id: STAGE.stepback,
    title: "Step-backs",
    about: "A fresh, read-only look at work that isn't converging: what was tried, why, and two or three ways forward.",
    role: "stepback",
    runs: "ticket",
    gated: false,
    readOnly: true,
    usage: "stepback",
    next: [
      { to: "lead", when: "one page, a proposal the lead decides" },
      { to: STAGE.build, when: "accepted: the ticket goes back with its page" },
      { to: STAGE.prRound, when: "accepted: the PR's rounds resume" },
    ],
  },
];

/** Stages a module adds (the ingest module's meeting reading and triage). A module's stage id must not be a core
 *  one's; a duplicate is ignored. */
export const STAGES = point<Stage>("stages");

/** Every stage: the core's, then the modules', in load order. */
export function allStages(): Stage[] {
  const out = [...CORE_STAGES];
  for (const s of STAGES.list()) if (!out.some((x) => x.id === s.id)) out.push(s);
  return out;
}

/** A stage by id, or null when no loaded module declares it. */
export const stageDef = (id: string): Stage | null => allStages().find((s) => s.id === id) ?? null;

/** The kinds of work a stage's tickets are about. */
export const stageWork = (id: string): string[] => stageDef(id)?.work ?? ["ticket"];

/** A ticket's own stage: what it was filed as, else its own work (build in a repo, research outside one). */
export const stageOf = (t: { stage?: string | null; repo: string | null }): string => t.stage || (t.repo ? STAGE.build : STAGE.research);

/** The role a stage runs when nothing chooses another; a stage no loaded module declares runs as its ticket would
 *  without one. */
export function defaultRole(stage: string, repo: string | null = null): string {
  const s = stageDef(stage);
  if (s) return s.role;
  return repo ? "coder" : "researcher";
}

/** Whether a ticket of this stage hands its code back through the review gate. */
export const isGated = (stage: string): boolean => stageDef(stage)?.gated ?? false;
