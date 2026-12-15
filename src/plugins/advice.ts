// What to do about a plugin that isn't ready, in order, each with the exact command and who runs it. Every place that
// reports a plugin's state (check, run, install, the role note, doctor, the lead's briefing) says it in these words,
// so a missing program reads the same wherever it's met.
import type { PluginCheck, Step } from "./requirements.ts";

export type Action = {
  /** Who can do it: the person alone (a program for the whole machine, a setting, a service), or the person or Radar. */
  who: "you" | "you or Radar";
  /** The command, or what to do when there's none. */
  do: string;
  /** What it does or fixes, in a few words. */
  why: string;
};

const cmdOf = (s: Step) => s.argv.join(" ");

/** The actions that make `pc` ready, first to last. Empty when it's ready. */
export function actions(pc: PluginCheck): Action[] {
  const out: Action[] = [];
  const system = pc.steps.filter((s) => s.system);
  const data = pc.steps.filter((s) => !s.system);
  if (system.length)
    out.push({
      who: "you",
      do: `radar plugin install ${pc.plugin} --programs`,
      why: `runs ${system.map(cmdOf).join(", ")}, for the whole machine${data.length ? ", then installs the rest into its data folder" : ""}`,
    });
  else if (data.length)
    out.push({
      who: "you or Radar",
      do: `radar plugin install ${pc.plugin}`,
      why: `into its data folder: ${data.map((s) => s.title.replace(/^install /, "")).join(", ")}`,
    });
  const seen = new Set<string>();
  for (const f of [...pc.findings, ...pc.skills.flatMap((s) => s.findings)]) {
    if (f.status !== "unavailable" || seen.has(f.what)) continue;
    seen.add(f.what);
    const fix = f.fix ?? "";
    const person =
      /^the person /.test(fix) || ["setting", "service", "plugin", "platform", "program", "runtime", "access"].includes(f.kind);
    out.push({
      who: person ? "you" : "you or Radar",
      do: fix.replace(/^the person [a-z ]+?: /, "") || "no fix Radar knows of",
      why: f.what,
    });
  }
  return out;
}

/** The actions as lines: `you: radar plugin install demo-video --programs   (installs brew install ffmpeg)`. */
export const actionLines = (pc: PluginCheck): string[] => actions(pc).map((a) => `${a.who}: ${a.do}   (${a.why})`);

/** The first thing to do, in one line, for a note or a list. */
export function nextStep(pc: PluginCheck): string | null {
  const a = actions(pc)[0];
  return a ? `${a.who === "you" ? "you run" : "run"} ${a.do}` : null;
}
