// The shapes of the review gate's answers (src/harness/reply.ts): what a reviewer and a verifier hand back. Each field's
// description is what the model reads about it.
import { type Static, Type } from "typebox";

export const FINDING = Type.Object({
  file: Type.String({ description: "The file, as a path from the repository's root." }),
  line: Type.Integer({ description: "The line the defect is at, in the change's head." }),
  kind: Type.Union([Type.Literal("correctness"), Type.Literal("security"), Type.Literal("tests"), Type.Literal("simplicity")]),
  severity: Type.Union([Type.Literal("important"), Type.Literal("minor")], {
    description: "important: fails in normal use or by an easy input, and should block. minor: a narrow trigger, a small consequence.",
  }),
  summary: Type.String({ description: "The defect, in one sentence." }),
  failure_scenario: Type.String({ description: "Given this input or state, this code does this wrong thing." }),
  evidence: Type.Optional(Type.String({ description: "The code path you read that shows it." })),
  class: Type.Optional(Type.String({ description: "A short reusable name for the kind of mistake, e.g. missing tenant scope." })),
});

export const REVIEW = Type.Object({
  findings: Type.Array(FINDING, { description: "Every real defect; an empty list when there are none." }),
});

export const VERDICT = Type.Object({
  verdict: Type.Union([Type.Literal("confirmed"), Type.Literal("plausible"), Type.Literal("rejected")]),
  reason: Type.String({ description: "One to three sentences naming the code that settles it." }),
  same_as_earlier: Type.Optional(
    Type.Boolean({ description: "Only when your task gives an earlier finding: whether this one makes the same claim." }),
  ),
});

/** A finding as the gate keeps it: what a reviewer's answer gives (Static<typeof FINDING>), and the stored findings it's
 *  matched against, whose kind and severity are any string. */
export type Raw = Omit<Static<typeof FINDING>, "kind" | "severity"> & { kind: string; severity: string };
