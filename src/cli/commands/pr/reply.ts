// `radar pr reply <thread> "<text>" | --file f`: answer a review thread.
import { readFileSync } from "node:fs";
import { replyThread } from "../../../prs/prs.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { acting, mediaBase, PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr reply",
  text: { pos: 1 },
  help: 'radar pr reply <thread> "<text>" | --file f     radar pr resolve <thread>     radar pr comment "<text>"',
  context: PR_CONTEXT,
  run: (c, a) => {
    const [arg, ...more] = a.pos;
    replyThread(
      prCtx(c),
      c.actor,
      acting(c, a),
      need(arg, "the thread id (radar pr show lists them)"),
      (() => {
        const t = [...more].join(" ");
        if (flag(a, "file")) return readFileSync(flag(a, "file") as string, "utf8");
        if (!t.trim()) throw new UsageError('radar pr reply <thread> "<text>"');
        return t;
      })(),
      mediaBase(a),
    );
    return out("replied");
  },
});
