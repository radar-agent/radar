// models.dev's catalogue (https://models.dev/api.json, no key): every provider's models with context, modalities,
// tool calls, reasoning, price, family and release date, and a canonical id across providers. The family and release
// date are what resolve a harness's alias (`opus`) to the model it names now.
import { canonicalModel, type ModelFacts, type ModelFactsSource } from "../../harness/priors.ts";

export const MODELS_DEV_URL = "https://models.dev/api.json";

type Model = {
  id?: string;
  name?: string;
  family?: string;
  release_date?: string;
  tool_call?: boolean;
  reasoning?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number };
  canonical_model_id?: string;
};
type Catalogue = Record<string, { id?: string; models?: Record<string, Model> }>;

/** The facts in models.dev's catalogue, one per canonical id: the model's maker's entry where there is one (the
 *  provider named in its canonical id), else the first provider's in name order. */
export function modelsDevFacts(body: Catalogue): ModelFacts[] {
  const out = new Map<string, { facts: ModelFacts; own: boolean }>();
  for (const provider of Object.keys(body).sort()) {
    for (const m of Object.values(body[provider]?.models ?? {})) {
      const raw = m.canonical_model_id ?? m.id ?? "";
      const model = canonicalModel(raw);
      if (!model) continue;
      const own = raw.includes("/") && raw.slice(0, raw.indexOf("/")) === provider;
      const had = out.get(model);
      if (had && (had.own || !own)) continue;
      out.set(model, {
        own,
        facts: {
          model,
          ...(m.name ? { name: m.name } : {}),
          ...(m.family ? { family: m.family } : {}),
          ...(m.release_date ? { released: m.release_date } : {}),
          ...(m.limit?.context ? { context: m.limit.context } : {}),
          ...(m.limit?.output ? { output: m.limit.output } : {}),
          ...(m.modalities?.input ? { input: m.modalities.input } : {}),
          ...(m.modalities?.output ? { outputs: m.modalities.output } : {}),
          ...(m.tool_call !== undefined ? { tools: m.tool_call } : {}),
          ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
          ...(m.cost?.input !== undefined && m.cost?.output !== undefined ? { price: { input: m.cost.input, output: m.cost.output } } : {}),
        },
      });
    }
  }
  return [...out.values()].map((v) => v.facts);
}

export const MODELS_DEV: ModelFactsSource = {
  id: "models.dev",
  label: "models.dev",
  doc: "models.dev's catalogue: context, modalities, tool calls, reasoning, price, and each model's family and release date",
  async fetch(get) {
    const r = await get(MODELS_DEV_URL, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${MODELS_DEV_URL}: HTTP ${r.status}`);
    return modelsDevFacts((await r.json()) as Catalogue);
  },
};
