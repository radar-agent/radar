// Codex as a service: the review gate's second reviewer (src/review/gate.ts). The person chooses how it signs in: the
// ChatGPT plan `codex login` keeps in ~/.codex, or the vault's OPENAI_API_KEY (shared with the codex/api connection).
// Codex prefers a key in its environment over its own login, so Radar passes one only when the key is the choice.
import type { Db } from "../data/db.ts";
import { onPath } from "../harness/harness.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { getMeta, readSecret } from "../secrets/vault.ts";
import { optionOf, type Service } from "./service.ts";

export const CODEX_KEY = "OPENAI_API_KEY";
/** An alternative name for the key, also read. */
export const LEGACY_CODEX_KEY = "OPEN_AI_API_KEY";
const keyStored = (db: Db) => !!getMeta(db, CODEX_KEY) || !!getMeta(db, LEGACY_CODEX_KEY);
export const CODEX_AUTH = ["auto", "chatgpt", "key", "off"] as const;

// `codex login status` spawns a process; its answer is cached for a minute.
let login: { at: number; chatgpt: boolean } | null = null;
export function signedInWithChatGpt(): boolean {
  if (login && nowMs() - login.at < 60_000) return login.chatgpt;
  const r = onPath("codex")
    ? run("codex", ["login", "status"], { timeoutMs: 15_000, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
    : null;
  login = { at: nowMs(), chatgpt: !!r?.ok && /chatgpt/i.test(`${r.stdout}${r.stderr}`) };
  return login.chatgpt;
}

export type CodexAuth = { via: "chatgpt" } | { via: "key"; key: string };

/** How the gate's Codex signs in, per the person's choice; null when it's off or can't (Claude then reviews alone), with why. */
export function codexAuth(v: { db: Db; home: Home }): CodexAuth | { via: null; why: string } {
  if (!onPath("codex")) return { via: null, why: "the codex CLI isn't installed" };
  const choice = optionOf(v.db, codexService, "auth");
  if (choice === "off") return { via: null, why: "Codex is turned off on the Services page" };
  if (choice !== "key" && signedInWithChatGpt()) return { via: "chatgpt" };
  if (choice === "chatgpt") return { via: null, why: "Codex is set to the ChatGPT plan but isn't signed in (codex login)" };
  const key = readSecret(v, CODEX_KEY).value || (getMeta(v.db, LEGACY_CODEX_KEY) ? readSecret(v, LEGACY_CODEX_KEY).value : null);
  return key ? { via: "key", key } : { via: null, why: `no ChatGPT sign-in (codex login) and no ${CODEX_KEY} in the vault` };
}

/** For "Needs fixing": why the gate would review with Claude alone, unless the person turned Codex off. Reads no secret. */
export function codexProblem(db: Db): string | null {
  if (!onPath("codex"))
    return "the review gate runs with Claude alone: install Codex for the second, independent reviewer (npm install -g @openai/codex), then sign in with `codex login`";
  const choice = optionOf(db, codexService, "auth");
  if (choice === "off") return null;
  if (choice !== "key" && signedInWithChatGpt()) return null;
  if (choice !== "chatgpt" && keyStored(db)) return null;
  return choice === "chatgpt"
    ? "Codex is set to your ChatGPT plan but isn't signed in, so the gate reviews with Claude alone (codex login)"
    : choice === "key"
      ? `Codex is set to an API key but ${CODEX_KEY} isn't in the vault, so the gate reviews with Claude alone (radar secret set ${CODEX_KEY})`
      : `Codex can't sign in, so the gate reviews with Claude alone: \`codex login\` with your ChatGPT plan, or radar secret set ${CODEX_KEY}`;
}

export const codexService: Service = {
  id: "codex",
  name: "Codex",
  doc: "OpenAI's Codex reviews each change alongside Claude, blind to Claude's review, read-only in the checkout.",
  secrets: [],
  connect: "codex login",
  connected: (db) => onPath("codex") && (signedInWithChatGpt() || keyStored(db)),
  options: [
    {
      key: "auth",
      label: "Sign in with",
      default: "auto",
      doc: "Your ChatGPT plan uses its Codex allowance; an API key is billed per token. A key in the environment would override the plan, so Radar passes it only when it's the one in use.",
      choices: [
        { value: "auto", label: "ChatGPT plan, else API key" },
        { value: "chatgpt", label: "ChatGPT plan only" },
        { value: "key", label: `API key only (${CODEX_KEY})` },
        { value: "off", label: "Off: Claude reviews alone" },
      ],
    },
  ],
  async check(c) {
    const a = codexAuth(c);
    return a.via ? { ok: true, account: a.via === "chatgpt" ? "ChatGPT plan" : "API key" } : { ok: false, why: a.why };
  },
  sources: [],
};
