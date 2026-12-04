// `radar trunk assign <ticket> <trunk>|--none`: a ticket's worker may land-branch onto and fast-forward the trunk.
import { assignTrunk } from "../../../pool/trunk.ts";
import { bool, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk assign",
  help: "radar trunk assign <ticket> <trunk>|--none               a ticket's worker may land-branch onto and fast-forward it",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "the ticket");
    const name = bool(a, "none") ? null : need(a.pos[1], "the trunk (or --none)");
    assignTrunk(c, id, name);
    return out(
      name
        ? `${id}'s worker may land branches onto ${name} and fast-forward it (when the repo's trunk_push allows).`
        : `${id} owns no trunk.`,
    );
  },
});
