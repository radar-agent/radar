// `radar relate <src> <kind> <dst>`: a relation between two tickets.
import { RELATIONS, type RelationKind, relate } from "../../tasks/tickets.ts";
import { need } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "relate",
  help: `radar relate <src> <kind> <dst>   ${RELATIONS.join(" | ")}`,
  context: { proc: "cli" },
  run: (c, a) => {
    const kind = need(a.pos[1], "relation kind") as RelationKind;
    relate(c.db, c.actor, need(a.pos[0], "source id"), need(a.pos[2], "target id"), kind);
    return out(`${a.pos[0]} ${kind} ${a.pos[2]}`);
  },
});
