// The ingest module's stages (src/tasks/stages.ts): reading a meeting and triaging messages. Each is a one-shot run on
// the stage's role (ingester, triager) unless a workflow names another.
import type { Stage } from "../tasks/stages.ts";

export const INGEST_STAGE = { meeting: "meeting", triage: "triage" } as const;

export const INGEST_STAGES: Stage[] = [
  {
    id: INGEST_STAGE.meeting,
    title: "Meeting reading",
    about: "A meeting's notes or transcript: what was promised, decided and learned.",
    role: "ingester",
    runs: "oneshot",
    gated: false,
    readOnly: true,
    usage: "oneshot",
    next: [{ to: "lead", when: "commitments and decisions, for the lead" }],
  },
  {
    id: INGEST_STAGE.triage,
    title: "Triage",
    about: "Messages from services that weren't said to Radar: what in them needs doing, or someone's answer.",
    role: "triager",
    runs: "oneshot",
    gated: false,
    readOnly: true,
    usage: "oneshot",
    next: [{ to: "lead", when: "what needs doing: a proposal for the lead" }],
  },
];
