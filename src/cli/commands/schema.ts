// `radar schema [resource] [--json]`: each kind of record, its operations, filters and fields (src/resources/).
import { fieldsOf, operations, RESOURCES, resource } from "../../resources/registry.ts";
import { bool } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "schema",
  help: "radar schema [resource] [--json]",
  context: null, // it reads the code's resources, not Radar's records
  run: (a) => {
    const name = a.pos[0];
    const list = name ? [resource(name)] : RESOURCES;
    if (bool(a, "json"))
      return out(
        JSON.stringify(
          list.map((r) => ({ name: r.name, doc: r.doc, id: r.id, operations: operations(r), filters: r.filters, fields: fieldsOf(r) })),
          null,
          2,
        ),
      );
    for (const r of list) {
      process.stdout.write(`\n${r.name} (${r.id}) — ${r.doc}\n`);
      for (const [op, v] of Object.entries(operations(r))) if (v !== true) process.stdout.write(`  no ${op}: ${v}\n`);
      if (Object.keys(r.filters).length)
        process.stdout.write(
          `  filters: ${Object.entries(r.filters)
            .map(([k, d]) => `--${k} (${d})`)
            .join(", ")}\n`,
        );
      for (const [k, f] of Object.entries(fieldsOf(r))) {
        const kind = f.type === "enum" ? (f.values ?? []).join("|") : f.type;
        process.stdout.write(`  ${k.padEnd(17)} ${f.access.padEnd(6)} ${`${kind}${f.nullable ? "?" : ""}`.padEnd(22)} ${f.doc}\n`);
      }
    }
    return 0;
  },
});
