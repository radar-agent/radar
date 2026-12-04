// Whether a configuration's provider may train on what Radar sends it (your code, your tickets, your conversations).
// Every model on the Models page carries one of four answers, from its harness's adapter (`dataUse`):
//
//   no        not trained on: a server you run; a provider's commercial API terms (the Anthropic API, the OpenAI API);
//             OpenRouter when Radar asks it, on every request, for providers that don't train (pi's routing setting)
//   setting   your account's own setting decides, and Radar can't read it: a Claude plan (claude.ai → Settings →
//             Privacy), a ChatGPT plan (Settings → Data controls), your OpenRouter account's privacy settings. Mark the
//             connection checked once you've turned training off, and Radar counts it as "no"
//   may       the provider may train on it: an OpenRouter model none of whose providers promise not to
//   unknown   Radar doesn't know this provider's terms; read them, then mark the connection checked if they don't train
//
// The switch "never use models that may train on my code" (catalog.privacy.noTraining) stops every configuration that
// isn't "no" (or a checked "setting" or "unknown") from running, and turns on OpenRouter's no-training routing for pi.
// Policies change: the sources are linked, and the answer is the provider's terms as of the date below, not a promise.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";

export type Trains = "no" | "setting" | "may" | "unknown";
/** `why`: one line a person can act on. `check`: where to read the terms or change the setting. */
export type DataUse = { trains: Trains; why: string; check?: string };

/** Checked 2026-11-30. */
export const TERMS = {
  anthropicApi: {
    why: "the Anthropic API's commercial terms: not trained on (kept 30 days)",
    check: "https://code.claude.com/docs/en/data-usage",
  },
  claudePlan: {
    why: "your Claude plan's setting decides (Free, Pro and Max train only if you allow it; Team and Enterprise don't)",
    check: "https://claude.ai/settings/data-privacy-controls",
  },
  openaiApi: {
    why: "the OpenAI API's terms: not trained on by default",
    check: "https://help.openai.com/en/articles/7730893-data-controls-faq",
  },
  chatgptPlan: {
    why: "your ChatGPT plan's setting decides (“Improve the model for everyone”; on by default for Free, Plus and Pro; Business and Enterprise don't train)",
    check: "https://chatgpt.com/#settings/DataControls",
  },
  gemini: {
    why: "the Gemini API trains on its free tier, not on a paid one: it depends on your key's plan",
    check: "https://ai.google.dev/gemini-api/terms",
  },
  ownServer: { why: "runs on a server you run: nothing leaves it" },
  openRouterAccount: {
    why: "OpenRouter routes to whichever provider serves it: your account's privacy setting decides whether that may be one that trains",
    check: "https://openrouter.ai/settings/privacy",
  },
  openRouterEnforced: { why: "Radar asks OpenRouter, on every request, for providers that don't train" },
  openRouterNone: {
    why: "none of OpenRouter's providers for this model promise not to train on it",
    check: "https://openrouter.ai/docs/guides/privacy/provider-logging",
  },
  unknown: (name: string) => ({
    why: `Radar doesn't know ${name}'s terms: read them, and mark the connection checked if it doesn't train`,
  }),
} as const;

/** OpenRouter's models that at least one provider serves without training on it: its list of zero-retention and
 *  safety-retention endpoints (GET /api/v1/endpoints/zdr, public), kept a day. Null when it can't be read. */
const CACHE = () => join(process.env.RADAR_HOME || tmpdir(), "cache", "openrouter-no-training.json");
let memo: { at: number; models: Set<string> | null } | null = null;
export function openRouterNoTraining(o: { refresh?: boolean } = {}): Set<string> | null {
  if (memo && !o.refresh && nowMs() - memo.at < 60_000) return memo.models;
  const file = CACHE();
  const fresh = existsSync(file) && nowMs() - statSync(file).mtimeMs < 86_400_000;
  if (o.refresh || !fresh) {
    // A child process, so discovery stays synchronous; no key is sent (the list is public).
    const r = run(
      process.execPath,
      [
        "-e",
        "fetch('https://openrouter.ai/api/v1/endpoints/zdr',{signal:AbortSignal.timeout(15000)}).then(r=>r.ok?r.text():Promise.reject(r.status)).then(t=>process.stdout.write(t),()=>process.exit(1))",
      ],
      { timeoutMs: 20_000, input: "" },
    );
    try {
      const ids = [
        ...new Set(
          ((JSON.parse(r.stdout) as { data?: { model_id?: string }[] }).data ?? [])
            .map((e) => e.model_id)
            .filter((x): x is string => Boolean(x)),
        ),
      ];
      if (ids.length) {
        mkdirSync(join(file, ".."), { recursive: true });
        writeFileSync(file, JSON.stringify(ids));
      }
    } catch {}
  }
  let models: Set<string> | null = null;
  try {
    models = new Set(JSON.parse(readFileSync(file, "utf8")) as string[]);
  } catch {}
  memo = { at: nowMs(), models };
  return models;
}

/** An OpenRouter model's answer: through Radar's routing setting (`enforced`), or your account's. */
export function openRouterDataUse(model: string | null, enforced: boolean): DataUse {
  const list = openRouterNoTraining();
  if (!list)
    return {
      trains: "unknown",
      why: "OpenRouter's list of providers that don't train couldn't be read",
      check: TERMS.openRouterAccount.check,
    };
  if (model && !list.has(model)) return { trains: "may", ...TERMS.openRouterNone };
  return enforced ? { trains: "no", ...TERMS.openRouterEnforced } : { trains: "setting", ...TERMS.openRouterAccount };
}

/** Set by tests: the OpenRouter list without the network. */
export function setOpenRouterNoTraining(models: string[] | null): void {
  memo = { at: nowMs(), models: models ? new Set(models) : null };
}
