// `radar pr push-fast-forward`: push this checkout's new commits on top of the PR's branch (never rewrites).
import { defineCommand } from "../../command.ts";
import { pushCommand } from "./push-rebased.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr push-fast-forward",
  help: "radar pr push-fast-forward       push this checkout's new commits on top of the PR's branch (never rewrites)",
  context: PR_CONTEXT,
  run: (c, a) => pushCommand(c, a, true),
});
