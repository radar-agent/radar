// `radar help`, built from the commands' own help (each command's `help`, src/cli/commands/) placed by the sections
// below. The docs site's CLI reference is this output (scripts/docs/generate.ts), so a command's entry is written once,
// in its file. test/cli.test.ts checks every entry is placed once and every command can be found.
import { point } from "../lib/modules.ts";
import type { Command } from "./command.ts";

/** An entry: a command's name for its first help entry, `name#n` for its n-th; or a line of its own (`{ note }`). */
export type Entry = string | { note: string };
/** A section of `radar help`: its entries are command names (`pr list`, or `connect#2` for a command's second entry) and
 *  notes, in order. */
export type Section = { id: string; title?: string; entries: Entry[]; flush?: true; after?: string };

/** The sections of `radar help`, in order. `title` is the section's first line; a section without one carries on the
 *  one before it after a blank line. Sections are a blank line apart, except a `flush` one, which starts on the line
 *  after the one before. The root command (`radar` alone) is "". */
export const SECTIONS: Section[] = [
  {
    id: "radar",
    title: "radar — a local orchestrator for AI coding agents\n",
    entries: ["init", "demo", "", "now", "find", "stop", "events", "registry add", "registry list"],
  },
  {
    id: "tickets",
    title: "tickets",
    entries: [
      "new",
      "list",
      "ready",
      "show",
      "status",
      "status#2",
      "status#3",
      "block",
      "relate",
      "note",
      "story",
      "story#2",
      "story#3",
      "story#4",
      "story#5",
      "tell",
      "peek",
      "handoff",
      "claim",
      "new#2",
      "new#3",
      "new#5",
      "new#6",
      "new#7",
      "done",
      "metrics",
      "finding",
      "proposal accept",
    ],
  },
  {
    id: "records",
    title: "records: every kind of record supports the same operations (radar schema shows fields and rules)",
    entries: ["get", "list#2", "create", "patch", "patch#2", "delete", "schema"],
  },
  { id: "repos", title: "repos and the checkout pool", entries: ["repo add", "repo list", "repo step", "repo services", "repo env"] },
  { id: "settings", title: "settings (each explained; the web UI's Settings page shows the same)", entries: ["settings"] },
  {
    id: "streams",
    title: "workstreams (named groups of work with workers and checkouts set aside; everything else is General)",
    entries: ["autonomy", "stream list", "stream new", "stream set", "stream hold", "stream resume", "stream rm", "new#4"],
  },
  { id: "pool", entries: ["pool", "pool repair", "pool shrink", "pool docker", "trash empty", "land", "resume", "doctor"] },
  { id: "processes", title: "processes", entries: ["ui", "inbox", "meet", "lead", "conductor", "logs"] },
  { id: "memory", title: "memory", entries: ["search", "trace", "digest", "flag accept", "rule depart", "sleep", "get#2"] },
  { id: "identity", title: "identity: who Radar is, and what it still doesn't know about you", entries: ["identity"] },
  {
    id: "asks",
    title: "asks: questions an agent can't decide (a worker's goes to the lead first; the lead's, and ones it passes on, to you)",
    entries: ["ask", "ask show", "ask list", "answer", "ask escalate"],
  },
  {
    id: "agents",
    title: "agents",
    entries: ["context", "review", "eval sycophancy", "classify", "usage", "usage#2", "usage#3"],
  },
  {
    id: "voices",
    title: "voices, writing and styles",
    entries: ["voice describe", "voice show", "write", "draft finish", "render", "style"],
  },
  {
    id: "pr",
    flush: true,
    title: "pull requests (Radar follows its own PRs, ones you hand it, and ones where your review is requested)",
    entries: [
      "pr list",
      "pr shepherd",
      "pr show",
      "pr diff",
      "pr order",
      "pr adopt",
      "pr takeover",
      "pr round",
      "pr rerequest",
      "pr request-review",
      "pr sync",
      "pr create",
      { note: "in a PR ticket's worker (or with --pr):" },
      "pr push-fast-forward",
      "pr push-rebased",
      "pr ready",
      "pr close",
      "pr reply",
      "pr rerun",
      "pr label",
      "pr review",
    ],
  },
  {
    id: "models",
    flush: true,
    title: "models (four layers: harness → connection → model → effort; a configuration is harness/connection/model[@effort])",
    entries: [
      "models status",
      "models privacy",
      "models checked",
      "models brief",
      "models list",
      "models enable",
      "models reset",
      "models pick",
      "models add",
      "models budget",
      "models note",
      "models route",
      "models route#2",
      "models route#3",
      "models test",
      "models key",
      "models server",
    ],
  },
  {
    id: "roles",
    flush: true,
    title: "roles (the kinds of agent Radar runs; the Roles page in the web UI shows the same)",
    entries: [
      "role list",
      "role show",
      "role new",
      "role set",
      "role remove",
      "role history",
      "role restore",
      "skill",
      "skill list",
      "skill new",
      "skill set",
      "skill stats",
    ],
  },
  {
    id: "machines",
    flush: true,
    title: "worker machines (docs/plans/machines.md)",
    entries: [
      "hub",
      "machine add",
      "machine remove",
      "machine list",
      "machine set",
      "machine set#2",
      "machine recheck",
      "node join",
      "node run",
      "node status",
      "version",
    ],
  },
  {
    id: "forges",
    title: "git hosts (pull requests on GitHub Enterprise, Forgejo, Gitea; github.com needs nothing)",
    entries: ["forge list", "forge add", "forge test", "forge hook", "forge remove"],
  },
  {
    id: "trunks",
    title: "trunks (local branches that collect landed work and go to the remote as one PR; never master)",
    entries: [
      "trunk create",
      "trunk status",
      "trunk land",
      "trunk land-branch",
      "trunk pull-fast-forward",
      "trunk push-fast-forward",
      "trunk open-pr",
      "trunk rebase-onto-base",
      "trunk push-rebased",
      "trunk adopt",
      "trunk assign",
      { note: "Pushing a trunk without asking needs the repo's trunk_push: fast-forward-after-land (radar repo set R --trunk-push …)." },
      { note: "A rewrite needs the person: they run it, or the lead passes --ask with a question they answered yes, or the repo's" },
      { note: "trunk_push is rewrite-with-lease (the lead rebases and force-pushes with a lease without asking)." },
    ],
  },
  {
    id: "secrets",
    title: "secrets (kept in Radar's own keychain, or a 0600 file; agents never see them)",
    entries: ["secret set", "secret set#2", "secret list", "secret rm", "secret move", "deps"],
  },
];

/** Sections modules add, after core's (src/lib/modules.ts). */
export const HELP_SECTIONS = point<Section>("help-sections");
/** Every section: core's, with each module's after the section its `after` names, or at the end. */
export function sections(): Section[] {
  const all = [...SECTIONS];
  for (const s of HELP_SECTIONS.list()) {
    const at = s.after ? all.findIndex((x) => x.id === s.after) : -1;
    all.splice(at < 0 ? all.length : at + 1, 0, s);
  }
  return all;
}

const entriesOf = (c: Command): string[] => (c.help === undefined ? [] : typeof c.help === "string" ? [c.help] : c.help);
const indent = (text: string) => text.replace(/^/gm, "  ");

/** Each section's lines, with which command each entry is (null for a note). Throws on an entry no command has. */
function layout(commands: readonly Command[]): { section: Section; entries: { owner: string | null; text: string }[] }[] {
  const byName = new Map(commands.map((c) => [c.name, c]));
  return sections().map((section) => ({
    section,
    entries: [
      ...section.entries.map((e) => {
        if (typeof e !== "string") return { owner: null, text: indent(e.note) };
        const [name = "", n = "1"] = e.split("#");
        const text = entriesOf(byName.get(name) ?? ({ help: [] } as unknown as Command))[Number(n) - 1];
        if (text === undefined) throw new Error(`radar help: no help entry ${e}`);
        return { owner: name, text: indent(text) };
      }),
      // Commands made from a definition elsewhere (a service's actions) go at the end of their group's section.
      ...commands.filter((c) => c.group === section.id).flatMap((c) => entriesOf(c).map((text) => ({ owner: c.name, text: indent(text) }))),
    ],
  }));
}

const render = (s: { section: Section; entries: { text: string }[] }) =>
  [...(s.section.title ? [s.section.title] : []), ...s.entries.map((e) => e.text)].join("\n");

/** `radar help`: every section, a blank line between them (none before a flush one). */
export const helpText = (commands: readonly Command[]): string =>
  layout(commands)
    .map((s, i) => `${i === 0 ? "" : s.section.flush ? "\n" : "\n\n"}${render(s)}`)
    .join("");

/** One section, after a blank line: what a usage error for a noun shows (`radar pr nonsense`). */
export function sectionText(commands: readonly Command[], id: string): string {
  const s = layout(commands).find((x) => x.section.id === id);
  if (!s) throw new Error(`radar help has no section ${id}`);
  return `\n${render(s)}`;
}

/** `radar <command> --help`: its entries, else (a verb documented on another's line) the entries that name it, else
 *  its noun's; each under its section's title. The root command and `radar help` are all of it. */
export function helpFor(commands: readonly Command[], name: string): string {
  if (name === "" || name === "help") return helpText(commands);
  const all = layout(commands);
  const pick = (keep: (e: { owner: string | null; text: string }) => boolean) =>
    all
      .map((s) => ({ section: s.section, entries: s.entries.filter(keep) }))
      .filter((s) => s.entries.length)
      .map((s) => render({ section: { ...s.section, title: s.section.title ?? "" }, entries: s.entries }).replace(/^\n/, ""))
      .join("\n\n");
  const mine = (owner: string | null, n: string) => owner !== null && (owner === n || owner.startsWith(`${n} `));
  // A line another command gives this one (`radar new … --issue`, from the trackers module) is this command's too.
  const extends_ = (text: string) => new RegExp(`^\\s*radar ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} …`).test(text);
  const named = new RegExp(`radar ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  const noun = name.split(" ").slice(0, -1).join(" ");
  // A verb documented on its noun's line with the others: `radar repo list | show <name> | set <name> …`.
  const verb = name.split(" ").at(-1) ?? "";
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const verbOn = noun ? new RegExp(`radar ${esc(noun)}\\b[^\\n]*(?:\\| |\\|)${esc(verb)}(?![\\w-])`) : null;
  return (
    pick((e) => mine(e.owner, name) || (e.owner !== null && extends_(e.text))) ||
    (verbOn ? pick((e) => e.owner !== null && verbOn.test(e.text)) : "") ||
    pick((e) => named.test(e.text)) ||
    (noun ? pick((e) => mine(e.owner, noun)) : "") ||
    `radar ${name} isn't in radar help: Radar runs it itself. radar help lists every command.`
  );
}
