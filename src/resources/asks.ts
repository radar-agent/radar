// Asks as a resource (see registry.ts): read, create, answer (patch), withdraw (delete).
import { answerAsk, createAsk, getAsk, listAsks, type Option, parseOption, withdrawAsk } from "../inbox/asks.ts";
import type { Record_, Resource } from "./registry.ts";

export const ask: Resource = {
  name: "ask",
  plural: "asks",
  doc: "A question an agent can't decide: why, the options with their cost and risk, and a recommendation. A worker's goes to the lead first, which answers it or passes it on to you.",
  id: "ask-xxxxxx",
  columns: ["id", "status", "ticket", "question"],
  filters: { status: "open|answered|withdrawn", ticket: "ticket id", for_whom: "lead|person" },
  why: { delete: "an ask is withdrawn, not deleted: patch it… or use radar inbox" },
  fields: {
    id: { type: "string", access: "ro", doc: "" },
    question: { type: "text", access: "create", required: true, doc: "" },
    why: { type: "text", access: "create", doc: "why it needs the person" },
    options: { type: "json", access: "create", doc: 'a list of {"choice", "cost", "risk"}, or of "choice | cost | risk" strings' },
    recommend: { type: "int", access: "create", nullable: true, doc: "the recommended option, 1-based" },
    context: { type: "list", access: "create", doc: "refs, URLs or absolute paths with the full story" },
    ticket: { type: "ref", ref: "ticket", access: "create", nullable: true, doc: "the work waiting on the answer" },
    status: { type: "enum", access: "ro", values: ["open", "answered", "withdrawn"], doc: "" },
    choose: { type: "int", access: "rw", virtual: true, doc: "answer with this option (1-based)" },
    answer: { type: "text", access: "rw", nullable: true, doc: "answer in your own words (with or without an option)" },
    choice: { type: "int", access: "ro", nullable: true, doc: "" },
    asked_by: { type: "string", access: "ro", doc: "" },
    created_at: { type: "timestamp", access: "ro", doc: "" },
    answered_by: { type: "string", access: "ro", nullable: true, doc: "" },
    answered_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
    for_whom: {
      type: "enum",
      access: "ro",
      values: ["lead", "person"],
      doc: "who answers it now: the lead first for a worker's, then the person (radar ask escalate)",
    },
    escalated_at: { type: "timestamp", access: "ro", nullable: true, doc: "when it went on to the person" },
    escalated_why: {
      type: "text",
      access: "ro",
      nullable: true,
      doc: "why it's the person's: the lead's words, or that it waited too long",
    },
  },
  list: (c, f) =>
    listAsks(c.db, { status: f.status, ticket: f.ticket, for: f.for_whom as "lead" | "person" | undefined }) as unknown as Record_[],
  get: (c, id) => getAsk(c.db, id) as unknown as Record_ | null,
  create(c, i) {
    const opts = (i.options as (Option | string)[] | undefined) ?? [];
    return createAsk(c.db, c.actor, {
      question: String(i.question),
      why: (i.why as string) ?? "",
      ticket: (i.ticket as string) ?? null,
      context: (i.context as string[]) ?? [],
      options: opts.map((o) => (typeof o === "string" ? parseOption(o) : o)),
      recommend: typeof i.recommend === "number" ? i.recommend - 1 : null,
    }) as unknown as Record_;
  },
  patch(c, id, i) {
    const choice = typeof i.choose === "number" ? i.choose - 1 : undefined;
    return answerAsk(
      c.db,
      c.actor,
      id,
      { choice, text: (i.answer as string | undefined) ?? undefined },
      { home: c.home },
    ) as unknown as Record_;
  },
  delete: (c, id) => withdrawAsk(c.db, c.actor, id, "withdrawn") as unknown as Record_,
};
