// `radar node work-run <ticket> --epoch N`: one assignment's run on a worker machine (the node daemon starts it).
import { workRun } from "../../../node/node.ts";
import { flag, need, needInt } from "../../args.ts";
import { defineCommand } from "../../command.ts";

export default defineCommand({
  name: "node work-run",
  hidden: true,
  context: { proc: "worker", console: "info" },
  run: async (c, a) => await workRun(c, need(a.pos[0], "ticket id"), needInt(flag(a, "epoch"), "--epoch")),
});
