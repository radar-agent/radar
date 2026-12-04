// `radar identity show [soul|persona|stance]`: the identity files, and whose each is (yours or the app's default).
import { IDENTITY, type IdentityFile, showIdentity } from "../../../identity/identity.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";

export function showIdentityFiles(c: Ctx, name?: string): number {
  const names = name ? [name as IdentityFile] : [...IDENTITY];
  for (const n of names) {
    const s = showIdentity(c.home, n);
    process.stdout.write(
      `===== ${n}.md (${s ? (s.layer === "home" ? "yours" : "the app's default") : "missing"}) =====\n${s?.text ?? ""}\n`,
    );
  }
  return 0;
}

export default defineCommand({
  name: "identity show",
  context: { proc: "cli", console: "info" },
  run: (c, a) => showIdentityFiles(c, a.pos[0]),
});
