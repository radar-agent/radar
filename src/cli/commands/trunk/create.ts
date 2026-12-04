// `radar trunk create <trunk> --repo R [--from <branch>]`: a local trunk from the base (or --from), registered.
import { createTrunk } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk create",
  help: "radar trunk create <trunk> --repo R [--from <branch>]     a local trunk from the base (or --from), registered",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const r = createTrunk(c, need(a.pos[0], "the trunk's name, e.g. ui-trunk"), need(flag(a, "repo"), "--repo <repo>"), flag(a, "from"));
    return out(`${r.repo}: made ${r.name} at ${r.at.slice(0, 9)}. Work that lands on it: radar new … --base ${r.name} --land local`);
  },
});
