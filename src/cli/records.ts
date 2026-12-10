// `radar get|create|patch|delete <resource>`: every kind of record through the same operations (src/resources/).
import { perform, RESOURCES, type Record_, resource } from "../resources/registry.ts";
import { type Args, bool, inputFrom, need } from "./args.ts";
import type { Ctx } from "./context.ts";
import { out, printRecord, printTable, stopMessage } from "./output.ts";

export function recordOp(c: Ctx, op: "get" | "create" | "patch" | "delete", a: Args): number {
  const r = resource(need(a.pos[0], `resource (${RESOURCES.map((x) => x.name).join(", ")})`));
  const id = a.pos[1];
  const json = bool(a, "json");
  const show = (v: Record_ | Record_[]) => {
    if (json) return out(JSON.stringify(v, null, 2));
    Array.isArray(v) ? printTable(r, v) : printRecord(r, v);
    return 0;
  };
  if (op === "get") return show(id ? perform(c, r.name, "get", { id }) : perform(c, r.name, "list", { filter: inputFrom(a) }));
  if (op === "create") return show(perform(c, r.name, "create", { input: inputFrom(a) }));
  if (op === "patch") {
    // `--append-<field> <text>` adds to a text field instead of replacing it.
    const appendFlags = [...a.flags.keys()].filter((k) => k.startsWith("append-"));
    const append = Object.fromEntries(
      appendFlags.map((k) => [k.slice("append-".length).replace(/-/g, "_"), a.flags.get(k)?.at(-1) as string]),
    );
    const input = inputFrom(a, ["accept", ...appendFlags]);
    // A ticket's acceptance, as `radar new` takes it: one --accept per criterion, replacing the list.
    const accept = r.name === "ticket" ? a.flags.get("accept") : undefined;
    if (accept?.length) input.acceptance = JSON.stringify(accept.map((text) => ({ text, done: false })));
    const v = perform(c, r.name, "patch", { id: need(id, `${r.name} id`), input, append }) as Record_;
    // A running ticket's worker was asked to stop: wait for it to save its work and hand the ticket on.
    if (r.name === "ticket" && input.status && input.status !== "in_progress" && v.status === "in_progress") {
      process.stdout.write(`${stopMessage(c, id as string)}\n`);
      return show(perform(c, "ticket", "get", { id }));
    }
    return show(v);
  }
  return show(perform(c, r.name, "delete", { id: need(id, `${r.name} id`) }));
}
