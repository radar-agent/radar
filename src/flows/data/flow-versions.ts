// The `flow_versions` table (src/flows/data/schema.ts): every version of every flow, with who made it and why. A flow is
// its newest version; one whose newest has no body was removed.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

/** A ticket step: the ticket it files. `title` and `brief` may use templates (`{title}`, `{input.x}`,
 *  `{steps.<id>.<field>}`; src/flows/template.ts). */
export const TicketStep = Type.Object({
  title: Type.String(),
  brief: Type.Optional(Type.String()),
  role: Type.Optional(Type.String()),
  stage: Type.Optional(Type.String()),
  /** Its repo (null: none, research); without one, the run's. */
  repo: Type.Optional(Nullable(Type.String())),
  labels: Type.Optional(Type.Array(Type.String())),
});

/** The kinds of value a step's output field holds: what its worker reports in a JSON block in its handoff. */
export const OutputKind = Type.Union([Type.Literal("string"), Type.Literal("number"), Type.Literal("boolean"), Type.Literal("list")]);
export type OutputKind = Static<typeof OutputKind>;

/** One branch of a parallel step: a ticket or a flow, as a step of its own would be. */
export const Branch = Type.Object({
  ticket: Type.Optional(TicketStep),
  flow: Type.Optional(Type.String()),
  /** A flow branch: the named values its run starts with (templates). */
  input: Type.Optional(Type.Record(Type.String(), Type.String())),
  results: Type.Optional(Type.Array(Type.String())),
  output: Type.Optional(Type.Record(Type.String(), OutputKind)),
});
export type Branch = Static<typeof Branch>;

/** One answer an ask step offers, and the state choosing it leaves by. */
export const AskOption = Type.Object({
  state: Type.String(),
  choice: Type.String(),
  cost: Type.Optional(Type.String()),
  risk: Type.Optional(Type.String()),
});

/** An ask step: a question for the person (or the lead), left by the option chosen. */
export const AskStep = Type.Object({
  question: Type.String(),
  why: Type.Optional(Type.String()),
  options: Type.Array(AskOption),
  /** The option recommended, by its state. */
  recommend: Type.Optional(Type.String()),
  /** Who answers it: the person (the default), or the lead. */
  for: Type.Optional(Type.Union([Type.Literal("person"), Type.Literal("lead")])),
});
export type AskStep = Static<typeof AskStep>;

/** One step: a ticket, another flow, branches run at once, or a question; and where to go by the state it ends up in. */
export const Step = Type.Object({
  title: Type.Optional(Type.String()),
  ticket: Type.Optional(TicketStep),
  flow: Type.Optional(Type.String()),
  /** A flow step: the named values its run starts with (templates). */
  input: Type.Optional(Type.Record(Type.String(), Type.String())),
  /** Branches started together; the step leaves by `all:<state>`, `any:<state>` or `<branch>:<state>`. */
  parallel: Type.Optional(Type.Record(Type.String(), Branch)),
  ask: Type.Optional(AskStep),
  /** States a ticket step's worker reports in its handoff (`Result: <state>`), beside the ticket's and its PR's own. */
  results: Type.Optional(Type.Array(Type.String())),
  /** Named values a ticket step's worker reports in a JSON block in its handoff; later steps read them. */
  output: Type.Optional(Type.Record(Type.String(), OutputKind)),
  /** How long the step may run (`30m`, `6h`, `2d`) before it's in state `timed-out`; an ask's is 3d unless it says. */
  timeout: Type.Optional(Type.String()),
  /** Run the step again, with new work, when it ends in one of these states, at most `max` times in a run (1 to 5),
   *  before its exits are tried. */
  retry: Type.Optional(Type.Object({ on: Type.Array(Type.String()), max: Type.Integer() })),
  /** At most this many visits in a run; the next one leaves by its `limit` exit instead of running. */
  maxVisits: Type.Optional(Type.Integer()),
  /** State → next step id, or `end:<name>`; tried in the order written, the first that holds is taken. `otherwise`
   *  is taken when the step's work is over and no other exit holds. */
  on: Type.Record(Type.String(), Type.String()),
});
export type Step = Static<typeof Step>;

/** A named value a flow starts with; one without a default must be given. */
export const FlowInput = Type.Object({ about: Type.Optional(Type.String()), default: Type.Optional(Type.String()) });

/** What starts a run by itself: a schedule, or an event in Radar's log that matches. */
export const Trigger = Type.Object({
  /** `every` (`6h`, `day`, `friday`), `at` (`HH:MM`) or `cron`, as plugins' jobs take (src/lib/schedule.ts). */
  schedule: Type.Optional(
    Type.Object({ every: Type.Optional(Type.String()), at: Type.Optional(Type.String()), cron: Type.Optional(Type.String()) }),
  ),
  /** An event's kind (`created`, `flow_ended`, `pr_closed`, …): each new one that matches `where` starts a run. */
  event: Type.Optional(Type.String()),
  /** Field → value the event must have: exact, `~regex`, or a list of either (any). Fields are the event's payload,
   *  with `actor`, `ticket` and, for a ticket's event, `labels`, `repo` and `title`. */
  where: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Array(Type.String())]))),
  /** The run's title, brief, input, repo and stream (templates: `{event.<field>}`, `{now}`). */
  title: Type.String(),
  brief: Type.Optional(Type.String()),
  input: Type.Optional(Type.Record(Type.String(), Type.String())),
  repo: Type.Optional(Type.String()),
  stream: Type.Optional(Type.String()),
  /** At most this many runs a day (default 10); past it the trigger waits, and the lead hears it. */
  max: Type.Optional(Type.Integer()),
});
export type Trigger = Static<typeof Trigger>;

export const FlowBody = Type.Object({
  title: Type.String(),
  about: Type.String(),
  start: Type.String(),
  steps: Type.Record(Type.String(), Step),
  /** At most this many steps entered in one run (loops included): past it the run stops as stuck. */
  maxSteps: Type.Optional(Type.Integer()),
  inputs: Type.Optional(Type.Record(Type.String(), FlowInput)),
  triggers: Type.Optional(Type.Array(Trigger)),
});
export type FlowBody = Static<typeof FlowBody>;

export const VersionRow = Type.Object({
  name: Type.String(),
  version: Type.Integer(),
  body: Nullable(FlowBody),
  by: Type.String(),
  at: Type.Integer(),
  why: Type.String(),
});
export type VersionRow = Static<typeof VersionRow>;

export const table = defineTable({ name: "flow_versions", row: VersionRow, key: ["name", "version"], json: ["body"] });

export const get = (db: Db, name: string, version: number): VersionRow | undefined => table.get(db, { name, version });
/** A flow's versions, newest first. */
export const of = (db: Db, name: string): VersionRow[] => table.list(db, { name }, { order: [["version", "desc"]] });
export const insert = (db: Db, row: VersionRow) => table.insert(db, row);
export const latest = (db: Db, name: string): VersionRow | undefined => of(db, name)[0];
/** Each flow's newest version, removed ones included (body null), by name. */
export function newest(db: Db): VersionRow[] {
  return (
    stmt(
      db,
      `SELECT v.* FROM flow_versions v
        WHERE v.version = (SELECT MAX(x.version) FROM flow_versions x WHERE x.name = v.name)
        ORDER BY v.name`,
    ).all() as Record<string, never>[]
  ).map((r) => table.decode(r) as VersionRow);
}
