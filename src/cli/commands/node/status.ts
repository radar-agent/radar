// `radar node status`: (on the worker machine) which hub it works for.
import { readConf } from "../../../node/node.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "node status",
  help: "radar node status              (on the worker machine) which hub it works for",
  context: { proc: "node", console: "info" },
  run: (c) => {
    const conf = readConf(c.home);
    return out(`This machine is ${conf.machine}, working for ${conf.hub} (certificate ${conf.fingerprint.slice(0, 23)}…).`);
  },
});
