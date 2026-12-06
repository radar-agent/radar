// `radar stream resume <name>`: end a stream's hold.
import { resumeStream } from "../../../tasks/autonomy.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printStreams } from "./shared.ts";

export default defineCommand({
  name: "stream resume",
  help: "radar stream resume <name|general>    end its hold",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "stream name");
    resumeStream(c, c.actor, id);
    return printStreams(c, [id]);
  },
});
