// `radar models add <connection> <model-id>`: offer a model the connection doesn't list (a new release).
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models add",
  help: "radar models add <connection> <model-id>   offer a model the connection doesn't list (a new release)",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const conn = need(a.pos[0], "connection");
    const model = need(a.pos[1], "model id, as the provider writes it");
    return change(
      c,
      [{ op: "add", connection: conn, model }],
      `${conn}/${model} added and switched on. Check it runs: radar models test ${conn}/${model}`,
    );
  },
});
