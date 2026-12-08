// States a single docs screenshot needs and the others mustn't show, set on a demo home (scripts/docs/demo-home.ts)
// through Radar's own functions, and taken off again the same way. site/scripts/screenshots.ts runs it around a shot
// that names a scene:
//
//   RADAR_HOME=<a demo home> node scripts/docs/demo-scenes.ts <scene> on|off
//
// A scene adds to the event log rather than rewinding it, so the shots that follow see its traces (a hold and its
// resume) but not the state itself. It refuses any home demo-home.ts didn't make.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = process.env.RADAR_HOME ? resolve(process.env.RADAR_HOME) : "";
if (!ROOT || !existsSync(join(ROOT, ".demo-home"))) throw new Error("set RADAR_HOME to a demo home (scripts/docs/demo-home.ts makes one)");
Object.assign(process.env, { RADAR_VAULT: "file", RADAR_NO_TMUTIL: "1", RADAR_NO_GPU_PROBE: "1" });

const { openDb } = await import("../../src/data/db.ts");
const tickets = await import("../../src/data/tables/tickets.ts");
const { loadConfig } = await import("../../src/lib/config.ts");
const { homeAt } = await import("../../src/lib/home.ts");
const { holdStream, resumeStream } = await import("../../src/tasks/autonomy.ts");
const { recordExit } = await import("../../src/conductor/worker.ts");
const { resumeWorkers } = await import("../../src/conductor/conductor.ts");

const home = homeAt(ROOT);
const db = openDb(home.db);
const cfg = loadConfig(home);
const PERSON = "human:alex";
const DAY = 86_400_000;

/** The next Monday at 9:00, local time. */
function nextMonday(): number {
  const d = new Date(Date.now() + DAY);
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}
function ticketTitled(title: string): string {
  const t = tickets.find(db, { title });
  if (!t) throw new Error(`the demo has no ticket titled "${title}"`);
  return t.id;
}

const SCENES: Record<string, { shows: string; on: () => void; off: () => void }> = {
  "held-stream": {
    shows: "the search workstream held by the person until next Monday",
    on: () =>
      holdStream({ db, home, cfg }, PERSON, "search", {
        why: "Waiting on the Meilisearch upgrade; nothing new until it's in",
        until: nextMonday(),
      }),
    off: () => resumeStream({ db, home, cfg }, PERSON, "search"),
  },
  "claude-limit": {
    shows: "claude/subscription held at its weekly usage limit, as a worker's exit reports it",
    on: () => {
      const resets = new Date(Date.now() + 2 * DAY);
      const when = `${resets.toLocaleString("en-US", { month: "short" })} ${resets.getDate()}, 9am`;
      recordExit({ db }, ticketTitled("Serve product images as AVIF with a WebP fallback"), {
        code: 1,
        ms: 6_000,
        usd: 0,
        why: `You've hit your weekly limit · resets ${when} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
        account: "claude/subscription",
        route: "claude/subscription/opus@high",
      });
    },
    off: () => {
      resumeWorkers(db, PERSON, "claude/subscription");
    },
  },
};

const [name, step] = process.argv.slice(2);
const scene = name ? SCENES[name] : undefined;
if (!scene || (step !== "on" && step !== "off"))
  throw new Error(
    `node scripts/docs/demo-scenes.ts <scene> on|off, a scene being one of:\n${Object.entries(SCENES)
      .map(([k, v]) => `  ${k}: ${v.shows}`)
      .join("\n")}`,
  );
scene[step]();
db.close();
