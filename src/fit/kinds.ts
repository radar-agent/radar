// The kinds of work and facets of difficulty this module brings (docs/plans/matching.md, "Scoring a task"). Each kind's
// anchors place work of that kind on the 1–100 difficulty scale; another module adds its own kinds and facets to the
// same points (src/tasks/rubric.ts). Every kind but writing reads code or the web as it works, so it needs tool calls.
import type { DifficultyFacet, WorkKind } from "../tasks/rubric.ts";

export const KINDS: WorkKind[] = [
  {
    id: "code",
    needs: { tools: true },
    doc: "changing a repository's code, tests or config",
    anchors: [
      [10, "the change and the file are named in the brief and a test exists (a rename, a config value, a message)"],
      [30, "a bug in one function, with a failing test or a clear reproduction; the repo has the pattern to copy"],
      [50, "a feature inside one subsystem, with one real design choice; tests to write"],
      [70, "a change across subsystems: an interface or schema changes, several decisions interact"],
      [90, "an open design across the system, a new approach, consequences hard to see from the code"],
    ],
  },
  {
    id: "research",
    needs: { tools: true },
    doc: "finding out: reading code, documents or the web and saying what's true",
    anchors: [
      [10, "find a documented fact (a setting's default, where a function is called)"],
      [30, "answer a question from a few sources that agree"],
      [50, "compare options against stated criteria, with evidence for each"],
      [70, "weigh conflicting sources into a recommendation"],
      [90, "a question nobody has framed yet: decide what to ask, then answer it"],
    ],
  },
  {
    id: "writing",
    doc: "prose for people: docs, messages, a changelog, a report",
    anchors: [
      [10, "fix wording or a fact in text that exists"],
      [30, "a short page or message from material that's all given"],
      [50, "a guide or report that organises several sources for one reader"],
      [70, "explain something subtle to readers who disagree or know little"],
      [90, "a piece whose argument and structure must be invented"],
    ],
  },
  {
    id: "review",
    needs: { tools: true },
    doc: "judging someone else's work: a diff, a plan, a document",
    anchors: [
      [10, "check a small change against a clear rule (a lint, a naming convention)"],
      [30, "review a change in one file for correctness, with tests to read"],
      [50, "review a feature's diff across a subsystem for bugs and design"],
      [70, "review a change whose risks are in interactions the diff doesn't show"],
      [90, "judge a design whose consequences reach across the system"],
    ],
  },
  {
    id: "planning",
    needs: { tools: true },
    doc: "deciding how work is done: a spec, a split into tickets, a design",
    anchors: [
      [10, "write the spec for a change already decided, files and test named"],
      [30, "spec a bug fix: find the cause and name the change and its test"],
      [50, "plan a feature in one subsystem: the decisions, the files, the order"],
      [70, "split work across subsystems into tickets that can run apart"],
      [90, "design an approach where none exists, with the trade-offs decided"],
    ],
  },
];

export const FACETS: DifficultyFacet[] = [
  {
    id: "coupling",
    asks: "how many parts interact, and how scattered the change is across files and subsystems (0: one place; 5: across the system)",
    usual: 1,
  },
  { id: "openness", asks: "how much is still to decide (0: a spec; 5: only a goal)", usual: 1 },
  { id: "novelty", asks: "whether there's a pattern to copy here (0: copy one; 5: must be worked out)", usual: 1 },
  {
    id: "checkability",
    asks: "whether a test or check says it's done (5: a test that proves it; 0: judgement only). A high score makes the work easier",
    inverse: true,
    usual: 3,
  },
  {
    id: "movement",
    asks: "whether the target moves while working: external systems, flaky environments, other PRs (0: still; 5: moving)",
    usual: 0,
  },
];
