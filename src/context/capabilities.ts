// What Radar may do on its own, one entry per capability, each with what decides it: the sliding scale of autonomy.
// Core's entries are here; a module adds its own (CAPABILITIES), so taking a module out takes its rows with it. The same
// list feeds `radar autonomy`, the lead's briefing ("What you may do") and its news when the person changes one, and
// the docs (test/capabilities.test.ts checks the autonomy page names every entry), so what Radar believes it may do
// and what it may do can't drift apart.
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import { type Autonomy, autonomyLine, autonomyOf, LEVELS } from "../tasks/autonomy.ts";

export type CapCtx = { db: Db; cfg: Config; home: Home };
/** Where a capability stands: `now` is the setting in words; `next`, when it's off, is what turns it on and who does it. */
export type CapState = { on: boolean; now: string; next?: string };
export type Capability = {
  id: string;
  /** What part of the job: Work, Roles, Pull requests, Messages, Improving itself. */
  area: string;
  /** What Radar may do while it's on, in the lead's words ("Start the work you queue without a yes"). */
  title: string;
  /** What it means for the person when it's on. */
  means: string;
  /** What decides it and who sets it. */
  control: string;
  /** Events that change it (`config_updated` with one of `keys`): the person's change is news to the lead. */
  events?: string[];
  keys?: string[];
  state: (c: CapCtx) => CapState;
};

export const CAPABILITIES = point<Capability>("capabilities");

const DRIVE = LEVELS.indexOf("drive");
const general = (c: CapCtx): Autonomy => autonomyOf(c.cfg, null);

/** A capability General's level gives at `need`: on, or what raises it (the lead up to the ceiling; the person beyond). */
function atLevel(need: number) {
  return (c: CapCtx): CapState => {
    const a = general(c);
    const now = `General ${autonomyLine(a)}`;
    if (a.effective >= need) return { on: true, now };
    const next =
      need > a.max
        ? `the person raises General's ceiling to ${need}: radar stream set general --autonomy-max ${need}`
        : a.pinned
          ? `the person unpins General (a pinned level you may lower, not raise)`
          : `you raise General to ${need} when the work calls for it: radar stream set general --autonomy ${need} --why "…"`;
    return { on: false, now, next };
  };
}

const always = (now: string) => (): CapState => ({ on: true, now });
const never = (why: string) => (): CapState => ({ on: false, now: why, next: "nothing: it stays the person's" });
const setting =
  (key: string, on: (cfg: Config) => boolean, now: (cfg: Config) => string, to: string) =>
  (c: CapCtx): CapState =>
    on(c.cfg)
      ? { on: true, now: now(c.cfg) }
      : { on: false, now: now(c.cfg), next: `the person sets ${key}: radar patch config --${key} ${to}` };

export const CORE_CAPABILITIES: Capability[] = [
  {
    id: "queue",
    area: "Work",
    title: "Plan and queue work yourself",
    means:
      "Radar files and queues tickets; at level 1 each batch waits in your inbox for a yes. At 0 what it files is a proposal you queue.",
    control: "General's autonomy level (each workstream can have its own): Radar sets it up to your ceiling",
    events: ["autonomy_set"],
    state: atLevel(1),
  },
  {
    id: "start",
    area: "Work",
    title: "Start the work you queue without the person's yes",
    means: "Queued work starts on its own; you see it running, not a question.",
    control: "General's autonomy level 2 (queue) or more",
    events: ["autonomy_set"],
    state: atLevel(2),
  },
  {
    id: "plan-pass",
    area: "Work",
    title: "Refill a workstream that runs dry with a plan pass",
    means: "When a stream's queue empties, a short planning run queues its next batch, even while Radar is busy.",
    control: "General's autonomy level 3 (plan), the default",
    events: ["autonomy_set"],
    state: atLevel(3),
  },
  {
    id: "roles",
    area: "Roles",
    title: "Set up roles and write skills",
    means:
      "Radar creates and changes roles (description, prompt, skills, tier, models) and writes skills when you ask, or when work keeps not fitting a role.",
    control: "always on; every change is in radar role history and can be undone",
    state: always("always"),
  },
  {
    id: "role-grants",
    area: "Roles",
    title: "Grant a role more power yourself (tools, write access, commits, MCP servers, services)",
    means:
      "Radar gives a role what the work needs without asking, and tells you what it gave and why. Below this, each grant is a question in your inbox.",
    control: "General's ceiling at 4 (drive): yours alone to set",
    events: ["autonomy_set"],
    state: (c) => {
      const a = general(c);
      const now = `General's ceiling ${a.max}`;
      return a.max >= DRIVE
        ? { on: true, now }
        : { on: false, now, next: `the person raises General's ceiling to ${DRIVE}: radar stream set general --autonomy-max ${DRIVE}` };
    },
  },
  {
    id: "open-prs",
    area: "Pull requests",
    title: "Open pull requests for reviewed work",
    means: "Work that passes review goes up as a PR (ready or draft) without waiting for you.",
    control: "prOpen and prPowers: yours to set",
    events: ["config_updated"],
    keys: ["prOpen", "prPowers"],
    state: setting(
      "prOpen",
      (cfg) => cfg.prOpen !== "off" && cfg.prPowers !== "none",
      (cfg) => `prOpen ${cfg.prOpen}, prPowers ${cfg.prPowers}`,
      "ready",
    ),
  },
  {
    id: "pr-replies",
    area: "Pull requests",
    title: "Push fixes to a PR and reply to and resolve its review threads",
    means: "The whole fix loop on a PR runs without stopping; a person's thread is only ever replied to, never resolved.",
    control: "prPowers push-reply: yours to set",
    events: ["config_updated"],
    keys: ["prPowers"],
    state: setting(
      "prPowers",
      (cfg) => cfg.prPowers === "push-reply",
      (cfg) => `prPowers ${cfg.prPowers}`,
      "push-reply",
    ),
  },
  {
    id: "request-reviews",
    area: "Pull requests",
    title: "Request the person's review on other people's PRs that nobody is reviewing",
    means: "The person is added as a reviewer where their team sees it, and a review is drafted for them.",
    control: "prUnreviewed: yours to set",
    events: ["config_updated"],
    keys: ["prUnreviewed"],
    state: setting(
      "prUnreviewed",
      (cfg) => cfg.prUnreviewed === "request",
      (cfg) => `prUnreviewed ${cfg.prUnreviewed}`,
      "request",
    ),
  },
  {
    id: "post-reviews",
    area: "Pull requests",
    title: "Post the reviews you write when the person is asked to review",
    means: "Radar's reviews go up under your GitHub account; an approving review still always waits for you.",
    control: "postReviews: yours to set",
    events: ["config_updated"],
    keys: ["postReviews"],
    state: setting(
      "postReviews",
      (cfg) => cfg.postReviews,
      (cfg) => `postReviews ${cfg.postReviews}`,
      "true",
    ),
  },
  {
    id: "merge",
    area: "Pull requests",
    title: "Approve or merge a pull request",
    means: "Never Radar's: there is no command for it, and an approving review always waits for you.",
    control: "none: always the person's",
    state: never("always the person's"),
  },
];

export const allCapabilities = (): Capability[] => [...CORE_CAPABILITIES, ...CAPABILITIES.list()];

/** `radar autonomy`: the whole scale, by area, each with where it stands and what would turn it on. */
export function capabilityReport(c: CapCtx): string {
  const out: string[] = [`What Radar may do on its own. General's autonomy: ${autonomyLine(general(c))}.`];
  let area = "";
  for (const cap of allCapabilities()) {
    if (cap.area !== area) out.push("", `${(area = cap.area)}:`);
    const s = cap.state(c);
    out.push(`  [${s.on ? "on " : "off"}] ${cap.title} (${s.now})`, `        ${cap.means}`, `        Decided by: ${cap.control}`);
    if (!s.on && s.next) out.push(`        To turn on: ${s.next}`);
  }
  return out.join("\n");
}

/** The briefing's lines: what the lead may do now, and what it may not, each with what would change it. */
export function capabilityBrief(c: CapCtx): string[] {
  const all = allCapabilities().map((cap) => ({ cap, s: cap.state(c) }));
  const on = all.filter((x) => x.s.on).map((x) => x.cap.title.charAt(0).toLowerCase() + x.cap.title.slice(1));
  const off = all
    .filter((x) => !x.s.on)
    .map((x) => `${x.cap.title.charAt(0).toLowerCase()}${x.cap.title.slice(1)} (${x.s.next ?? x.s.now})`);
  return [
    `- What you may do on your own (radar autonomy explains each; when the person changes one, you hear it): ${on.join("; ")}.`,
    ...(off.length ? [`- Not yet: ${off.join("; ")}.`] : []),
  ];
}

/** The capabilities an event changes: by its kind, and for `config_updated` by the keys it changed. */
export function capabilitiesChangedBy(kind: string, payload: Record<string, unknown>): Capability[] {
  const changed = kind === "config_updated" ? Object.keys((payload.changes as Record<string, unknown>) ?? {}) : [];
  return allCapabilities().filter(
    (cap) => cap.events?.includes(kind) && (kind !== "config_updated" || cap.keys?.some((k) => changed.includes(k))),
  );
}
