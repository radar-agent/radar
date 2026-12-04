// `radar pr takeover <url|o/r#n>`: `radar pr adopt` for a PR Radar was reviewing, from review to shepherding it.
import { defineCommand } from "../../command.ts";
import { adopt } from "./adopt.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr takeover",
  help: "radar pr takeover <url|o/r#n>    the same for a PR Radar was reviewing: from review to shepherding it over the line",
  context: PR_CONTEXT,
  run: adopt,
});
