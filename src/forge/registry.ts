// Every git host adapter Radar has (src/forge/adapter.ts), and finding the one for a kind or a host. Adding an adapter
// is a folder under src/forge/ and a line here (src/forge/README.md); test/forge-contract.test.ts checks each one.
import type { ForgeKind } from "../lib/config-sections.ts";
import type { ForgeAdapter } from "./adapter.ts";
import { ForgeError } from "./forge.ts";
import { gitea } from "./gitea/adapter.ts";
import { github } from "./github/adapter.ts";
import { gitlab } from "./gitlab/adapter.ts";

/** The adapters, in the order a host with no entry is matched against them. The first is the default: the forge for
 *  a PR Radar meets on no repo it knows (one adopted by URL). */
export const ADAPTERS: readonly ForgeAdapter[] = [github, gitea, gitlab];

/** The adapter that serves a kind. */
export function forgeAdapter(kind: ForgeKind | string): ForgeAdapter {
  const a = ADAPTERS.find((x) => x.kinds.includes(kind as ForgeKind));
  if (!a) throw new ForgeError(`no git host adapter for ${kind} (${ADAPTERS.flatMap((x) => x.kinds).join(", ")})`);
  return a;
}

/** What people call a kind ("Forgejo"). */
export const forgeLabel = (kind: ForgeKind | string) => forgeAdapter(kind).label(kind as ForgeKind);

/** The forge a host is with no entry for it: one an adapter always knows (github.com), or one it finds on this machine
 *  (a GitHub Enterprise host gh is logged in to). `known` stands in for each adapter's `knownHosts` (tests). */
export function publicForge(
  host: string,
  known: (a: ForgeAdapter) => string[] = (a) => a.knownHosts?.() ?? [],
): { kind: ForgeKind; host: string } | null {
  for (const a of ADAPTERS) {
    const h = a.publicHosts?.[host];
    if (h) return { kind: a.kinds[0] as ForgeKind, host: h };
  }
  for (const a of ADAPTERS) if (a.knownHosts && known(a).includes(host)) return { kind: a.kinds[0] as ForgeKind, host };
  return null;
}

/** The default forge, for a PR on no repo Radar knows. */
export const defaultForge = () => {
  const a = ADAPTERS[0] as ForgeAdapter;
  const host = Object.values(a.publicHosts ?? {})[0] ?? "";
  return a.connect({ kind: a.kinds[0] as ForgeKind, host });
};
