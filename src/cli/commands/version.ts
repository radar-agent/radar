// `radar version`: a worker machine gets work only on the hub's version.
import { RADAR_VERSION } from "../../lib/version.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "version",
  help: "radar version                  this Radar's version: a worker machine gets work only on the hub's version",
  context: null,
  run: () => out(RADAR_VERSION),
});
