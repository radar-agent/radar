// A git host's adapter: everything core needs to know about one kind of forge, so nothing outside src/forge/<name>/
// asks which forge it is. The list of adapters is src/forge/registry.ts; adding one: src/forge/README.md.

import type { ForgeHost, ForgeKind } from "../lib/config-sections.ts";
import type { Forge } from "./forge.ts";

/** What connecting to one host needs: its entry (normalised host, its web address, the account), and the API token
 *  from Radar's vault when the adapter is reached by token. */
export type Connect = { kind: ForgeKind; host: string; url?: string; user?: string; token?: string };

export type ForgeAdapter = {
  /** Its folder under src/forge/. */
  name: string;
  /** The config `kind`s it serves (`forges[].kind`). One adapter can serve close relatives (Forgejo and Gitea). */
  kinds: readonly ForgeKind[];
  /** What people call a kind: "GitHub", "Forgejo". */
  label: (kind: ForgeKind) => string;
  /** false: Radar recognises its remotes (branches push), but opens and follows no pull requests there. */
  follows: boolean;
  /** How Radar reaches it. `token`: an API token in Radar's vault, named by the entry's `secret` (required). `login`:
   *  the adapter's own CLI login, so Radar holds no token; an entry's `user` picks one of that CLI's accounts. */
  auth: "token" | "login";
  /** Hosts that are this forge with no entry, each to the host Radar calls it (`ssh.github.com` is github.com). */
  publicHosts?: Readonly<Record<string, string>>;
  /** More hosts that are this forge with no entry, found on this machine (the hosts `gh` is logged in to). */
  knownHosts?: () => string[];
  /** Repos may sit in nested groups (`group/sub/app`). Without it a repo is exactly `owner/name`. */
  nested: boolean;
  /** Its poll reports a real request budget (GitHub's hourly points), which sets how often Radar polls. */
  rateLimited: boolean;
  /** The webhook events to tick on the host (`radar forge hook`), in its own words. */
  hookEvents: string;
  /** What the host itself must allow before its webhooks reach Radar, if anything (the Git hosts page). */
  hookNote?: string;
  /** How to connect one, for the person (the Git hosts page): where its token comes from, or what an entry adds. */
  setup?: string;
  /** Why a host can't be used as it stands (its CLI isn't logged in there), or null. A missing token is core's to
   *  report, not the adapter's. */
  problem?: (host: string, entry: ForgeHost | null) => string | null;
  /** The Forge for one host. Throws a ForgeError when it can't be (one that doesn't follow PRs). */
  connect: (o: Connect) => Forge;
  /** Reaches the host and returns the account's name, or throws with why. */
  who: (o: Connect) => string;
};
