// A ticket's kind of work (a fix, docs, a migration…): what measuring and matching keep their numbers by, so a
// configuration is judged against work like the work it gets. A module that knows a ticket's kind says so here; the
// first answer decides, and with none each reader infers one its own way (the evals module: src/evals/scorecard.ts).
import { point } from "../lib/modules.ts";

/** What a kind is asked about: the ticket, and the stage and role of the run when there is one. */
export type KindQuestion = {
  id: string;
  title: string;
  labels: string[];
  repo: string | null;
  stage?: string | null;
  role?: string | null;
};

/** Modules that know a ticket's kind of work (src/lib/modules.ts): a word such as `fix` or `migration`, or null. */
export const TASK_KINDS = point<{ id: string; kindOf: (q: KindQuestion) => string | null }>("task-kinds");

/** The kind the first module that knows says, or null. A module that throws is passed over. */
export function taskKind(q: KindQuestion): string | null {
  for (const k of TASK_KINDS.list()) {
    try {
      const kind = k.kindOf(q)?.trim();
      if (kind) return kind;
    } catch {}
  }
  return null;
}
