// The stories module's stage (src/tasks/stages.ts): rewriting a ticket's story as one current account. A one-shot run
// on the stage's role (storyteller) unless a workflow names another.
import type { Stage } from "../tasks/stages.ts";

export const STORY_STAGE = "story";

export const STORY_STAGES: Stage[] = [
  {
    id: STORY_STAGE,
    title: "Story writing",
    about: "A ticket's story rewritten from its whole record, so its description reads as one current account of the work.",
    role: "storyteller",
    runs: "oneshot",
    gated: false,
    readOnly: true,
    usage: "oneshot",
    next: [],
  },
];
