// Where Radar keeps things. Two places, never mixed:
//   the app      this repo: code, plus defaults/ (who Radar is, roles, the stance policy, bundled skills and styles)
//   your home    RADAR_HOME (default ~/.radar), or a profile of it: config, the database, memory, voices, styles,
//                skills, documents, sources, the checkout pool and logs. Nothing you configure or create goes in the
//                app.
// A file is looked up project (.radar/, once trusted) -> home -> app defaults, so you override a default by putting a
// file of the same name in your home (layers.ts).
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { excludeFromIndexing } from "./hygiene.ts";

/** The app's root (this repo or the installed package). */
export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const APP_DEFAULTS = join(APP_ROOT, "defaults");

export type Home = {
  root: string;
  /** The profile this home belongs to ("default" for RADAR_HOME itself). */
  profile: string;
  db: string;
  logs: string;
  /** Checkout pool: <pool>/<repo>/slot-<n>. */
  pool: string;
  /** Markdown context per ticket: <context>/<task-id>.md. */
  context: string;
  /** Slots being shrunk away are renamed here first, then deleted by `radar trash empty` in the foreground. */
  trash: string;
  /** Raw material: transcripts, imported documents, captured edits. */
  sources: string;
  /** What Radar writes for you: drafts, documents, decks. */
  documents: string;
  /** Your skills, roles, prompts, styles and voices (each overrides the app default of the same name). */
  skills: string;
  roles: string;
  prompts: string;
  styles: string;
  voices: string;
  /** What harnesses report about their runs' requests and tool calls, one file per session, until the usage ledger
   *  reads it (src/harness/telemetry.ts). Files go after two weeks. */
  telemetry: string;
};

export function homeAt(root: string, profile = "default"): Home {
  return {
    root,
    profile,
    db: join(root, "radar.db"),
    logs: join(root, "logs"),
    // Spotlight skips directories named `*.noindex`.
    pool: join(root, "pool.noindex"),
    context: join(root, "context"),
    trash: join(root, "trash.noindex"),
    sources: join(root, "sources"),
    documents: join(root, "documents"),
    skills: join(root, "skills"),
    roles: join(root, "roles"),
    prompts: join(root, "prompts"),
    styles: join(root, "styles"),
    voices: join(root, "voices"),
    telemetry: join(root, "telemetry"),
  };
}

/** RADAR_HOME (or ~/.radar); with a profile (RADAR_PROFILE or `radar -p <name>`), <home>/profiles/<name>, a home of its
 * own that can run beside the others. */
export function defaultHome(env: NodeJS.ProcessEnv = process.env): Home {
  const base = env.RADAR_HOME || join(homedir(), ".radar");
  const profile = env.RADAR_PROFILE;
  // A child of a profiled Radar inherits both RADAR_HOME (already the profile's home) and RADAR_PROFILE: don't nest.
  if (profile && profile !== "default" && !base.endsWith(join("profiles", profile))) {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(profile)) throw new Error(`profile ${profile}: use a-z, 0-9, _ -`);
    return homeAt(join(base, "profiles", profile), profile);
  }
  if (profile && profile !== "default") return homeAt(base, profile);
  return homeAt(base);
}

/** Creates the home's directories and keeps indexers out of the heavy ones. */
export function ensureHome(h: Home): Home {
  for (const d of [h.root, h.logs, h.pool, h.context, h.trash, h.sources, h.documents, h.skills, h.roles, h.prompts, h.styles, h.voices])
    mkdirSync(d, { recursive: true });
  for (const d of [h.root, h.pool, h.trash]) excludeFromIndexing(d);
  return h;
}
