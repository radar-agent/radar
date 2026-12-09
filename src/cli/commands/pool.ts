// `radar pool`: every checkout slot. Its verbs (repair, shrink, docker) are in pool/.
import { slotsOf } from "../../pool/pool.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "pool",
  help: "radar pool                    every slot: repo, state, whose it is (General or a stream), ticket, path",
  context: { proc: "cli", console: "info" },
  run: (c) => {
    const slots = slotsOf(c.db);
    if (!slots.length) return out("(no slots yet: they're created on first use, up to each repo's pool size)");
    for (const s of slots)
      process.stdout.write(
        `${s.repo}/slot-${s.idx}  ${s.state.padEnd(6)}  ${(s.stream ?? "General").padEnd(10)}  ${s.ticket ?? "-"}  ${s.path}${s.broken_why ? `  (${s.broken_why})` : ""}\n`,
      );
    return 0;
  },
});
