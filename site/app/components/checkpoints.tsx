// <Checkpoints />: the settings that decide how much of the work waits for the person, each with its real values and
// default, and what the choice means. Three presets set them all: hands-on, Radar's defaults, hands-off. The values and
// defaults are Radar's own (src/lib/config.ts DEFAULT_CONFIG, src/services/service.ts defaultGrant, src/evals, the ask
// node's `for`), and who may change each is its policy (src/policy/policy.ts: grants, ceilings and pins are the person's).
import { asMarkdown } from "fumadocs-core/server";
import { Lock } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";

type Row = {
  id: string;
  what: string;
  how: string;
  choices: { label: string; means: string; waits: boolean }[];
  /** The default's index. */
  def: number;
  href: string;
};

export const CHECKPOINTS: Row[] = [
  {
    id: "plan",
    what: "Work Radar plans for a workstream",
    how: "radar stream set <name> --autonomy 0-3",
    choices: [
      { label: "Suggest", means: "What Radar files is a proposal you queue.", waits: true },
      { label: "Ask", means: "Radar plans and queues; each batch waits for your yes.", waits: true },
      { label: "Queue", means: "What Radar plans starts on its own.", waits: false },
      { label: "Plan", means: "When a workstream runs dry, Radar plans its next batch too.", waits: false },
    ],
    def: 3,
    href: "/docs/automation/autonomy",
  },
  {
    id: "questions",
    what: "A question in a workflow",
    how: "each question node's for: person | lead",
    choices: [
      { label: "You", means: "The run waits in your inbox for your answer.", waits: true },
      { label: "Radar", means: "Radar answers, and passes it to you when the call is really yours.", waits: false },
    ],
    def: 0,
    href: "/docs/automation/flows#ask-the-person",
  },
  {
    id: "messages",
    what: "A message other people will read",
    how: "radar services set <id> --grant <verb>=ask|auto|never",
    choices: [
      { label: "Wait", means: "It waits in your inbox: send, edit, send back or drop.", waits: true },
      { label: "Send", means: "It goes out as Radar writes it.", waits: false },
      { label: "Never", means: "Radar may not send it at all.", waits: true },
    ],
    def: 0,
    href: "/docs/integrations/tools-and-services",
  },
  {
    id: "prs",
    what: "Finished, reviewed code",
    how: "prOpen: off | draft | ready",
    choices: [
      { label: "Don't open", means: "It waits in your inbox until you open the pull request.", waits: true },
      { label: "Draft PR", means: "Radar opens a draft pull request for you to mark ready.", waits: true },
      { label: "Ready PR", means: "Radar opens a pull request ready for review.", waits: false },
    ],
    def: 2,
    href: "/docs/automation/pull-requests",
  },
  {
    id: "workflows",
    what: "Radar changing its own workflows",
    how: "General's ceiling: radar stream set general --autonomy-max 2-4",
    choices: [
      { label: "Drafts", means: "Radar drafts a change and asks you to make it live.", waits: true },
      { label: "Settings", means: "Radar changes limits, timeouts and roles; a new shape waits for you.", waits: false },
      { label: "Everything", means: "Radar changes a workflow's steps too, and tells you why.", waits: false },
    ],
    def: 1,
    href: "/docs/automation/flows#who-can-change-what",
  },
  {
    id: "improve",
    what: "Radar improving its roles",
    how: "radar improve level off|propose|apply",
    choices: [
      { label: "Off", means: "Roles run as you wrote them.", waits: true },
      { label: "Propose", means: "Radar tests a change on real work and asks before keeping it.", waits: true },
      { label: "Apply", means: "Radar keeps what does better, tells you with the numbers, and undoes what doesn't hold up.", waits: false },
    ],
    def: 2,
    href: "/docs/automation/improving",
  },
];

const PRESETS: { label: string; values: number[] }[] = [
  { label: "Hands on", values: [1, 0, 0, 1, 0, 1] },
  { label: "Radar's defaults", values: CHECKPOINTS.map((r) => r.def) },
  { label: "Hands off", values: [3, 1, 1, 2, 2, 2] },
];

function CheckpointsView() {
  const [picked, setPicked] = useState<number[]>(CHECKPOINTS.map((r) => r.def));
  const waits = CHECKPOINTS.filter((r, i) => r.choices[picked[i] ?? r.def]?.waits).length;
  return (
    <div data-capture="checkpoints" className="overflow-hidden rounded-xl border border-fd-border bg-fd-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-fd-border px-4 py-3">
        {PRESETS.map((p) => {
          const values = p.values;
          const on = values.every((v, i) => v === picked[i]);
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={on}
              onClick={() => setPicked(values)}
              className={cn(
                "rounded-full border px-3 py-1 text-sm transition-colors",
                on
                  ? "border-fd-primary bg-fd-primary/15 text-fd-foreground"
                  : "border-fd-border text-fd-muted-foreground hover:text-fd-foreground",
              )}
            >
              {p.label}
            </button>
          );
        })}
        <span className="ml-auto text-sm text-fd-muted-foreground">
          <span className="font-semibold text-fd-foreground">{waits}</span> of {CHECKPOINTS.length} wait for you
        </span>
      </div>
      <ul className="divide-y divide-fd-border">
        {CHECKPOINTS.map((r, i) => {
          const at = picked[i] ?? r.def;
          const c = r.choices[at];
          return (
            <li key={r.id} className="grid gap-2 px-4 py-3 md:grid-cols-[14rem_1fr] md:items-center">
              <div>
                <a href={r.href} className="text-sm font-medium text-fd-foreground hover:text-fd-primary">
                  {r.what}
                </a>
                <p className="font-mono text-[0.68rem] text-fd-muted-foreground [font-variant-ligatures:none]">{r.how}</p>
              </div>
              <div>
                <fieldset className="inline-flex flex-wrap rounded-md border border-fd-border p-0.5">
                  <legend className="sr-only">{r.what}</legend>
                  {r.choices.map((x, j) => (
                    <button
                      key={x.label}
                      type="button"
                      aria-pressed={j === at}
                      onClick={() => setPicked((p) => p.map((v, k) => (k === i ? j : v)))}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs transition-colors",
                        j === at
                          ? x.waits
                            ? "bg-amber-400/20 text-amber-700 dark:text-amber-200"
                            : "bg-fd-primary/20 text-fd-foreground"
                          : "text-fd-muted-foreground hover:text-fd-foreground",
                      )}
                    >
                      {x.label}
                      {j === r.def ? <span className="ml-1 text-[0.6rem] opacity-70">default</span> : null}
                    </button>
                  ))}
                </fieldset>
                <p className="mt-1 text-sm text-fd-muted-foreground">{c?.means}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="flex items-start gap-2 border-t border-fd-border px-4 py-3 text-sm text-fd-muted-foreground">
        <Lock className="mt-0.5 size-3.5 shrink-0 text-fd-primary" />
        Radar works inside these limits and can't widen them: a ceiling, a grant and a pin are yours alone to change, and every action an
        agent takes passes Radar's guardrail first.
      </p>
    </div>
  );
}

export function checkpointsMarkdown(): string {
  return [
    "**How much waits for you, and what decides it** (each default marked):",
    "",
    ...CHECKPOINTS.map(
      (r) =>
        `- **${r.what}** (\`${r.how}\`): ${r.choices.map((c, j) => `${c.label}${j === r.def ? " (default)" : ""}: ${c.means}`).join(" ")}`,
    ),
    "",
    "Radar works inside these limits and can't widen them: a ceiling, a grant and a pin are yours alone to change.",
  ].join("\n");
}

export function Checkpoints() {
  return asMarkdown() ? `\n${checkpointsMarkdown()}\n\n` : <CheckpointsView />;
}
