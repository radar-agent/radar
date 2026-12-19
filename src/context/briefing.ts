// What modules tell the lead (src/lib/modules.ts): sections of its briefing (src/context/situation.ts) and problems for
// its "Needs fixing" list, each read fresh; and, in its operating manual (src/context/compile.ts), a line for "Your
// controls, at a glance" and paragraphs on how to use what the module brings.
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";

export type BriefingCtx = { db: Db; home: Home; cfg: Config };

/** A section of the briefing: its lines, or none when there's nothing to say. */
export const BRIEFING = point<(c: BriefingCtx) => string[]>("briefing");

/** Problems with the setup that will bite, each a line with its fix. */
export const SETUP_PROBLEMS = point<(c: BriefingCtx) => string[]>("setup-problems");

/** A line of "Your controls, at a glance": `- *What*: commands`, where `{{glance}}` stands in operating.md. */
export const GLANCE = point<string>("glance");

/** A paragraph of the operating manual, where `{{modules}}` stands in operating.md. */
export const OPERATING = point<string>("operating");

/** A few words a module adds after a ticket where the briefing lists it (the fit module: its kind, difficulty and size),
 *  or null. */
export const TICKET_NOTES = point<(db: Db, ticket: string) => string | null>("ticket-notes");

/** A section a module adds to the prompt of an agent working on a ticket, after its brief and acceptance (the trackers
 *  module: the records its work is for, as last read), or null. Read from the database only: no network. */
export const TICKET_CONTEXT = point<(db: Db, ticket: string) => string | null>("ticket-context");
