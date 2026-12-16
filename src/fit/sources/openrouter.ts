// OpenRouter's public models list (https://openrouter.ai/api/v1/models, no key): each model's context, modalities,
// whether it calls tools and reasons, and its price. Facts, never ability.
import { canonicalModel, type ModelFacts, type ModelFactsSource } from "../../harness/priors.ts";
import { iso } from "../../lib/time.ts";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/models";

type Model = {
  id?: string;
  name?: string;
  created?: number;
  context_length?: number | null;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  pricing?: { prompt?: string; completion?: string };
  top_provider?: { max_completion_tokens?: number | null };
  supported_parameters?: string[];
};

const perMillion = (s: string | undefined): number | null => {
  const n = Number(s);
  return s !== undefined && Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e4) / 1e4 : null;
};

/** The facts in OpenRouter's answer, the first of each canonical id. */
export function openRouterFacts(body: { data?: Model[] }): ModelFacts[] {
  const out = new Map<string, ModelFacts>();
  for (const m of body.data ?? []) {
    const model = canonicalModel(m.id ?? "");
    if (!model || out.has(model)) continue;
    const input = perMillion(m.pricing?.prompt);
    const output = perMillion(m.pricing?.completion);
    const params = m.supported_parameters ?? [];
    out.set(model, {
      model,
      ...(m.name ? { name: m.name.replace(/^[^:]+:\s*/, "") } : {}),
      ...(m.created ? { released: iso(m.created * 1000).slice(0, 10) } : {}),
      ...(m.context_length ? { context: m.context_length } : {}),
      ...(m.top_provider?.max_completion_tokens ? { output: m.top_provider.max_completion_tokens } : {}),
      ...(m.architecture?.input_modalities ? { input: m.architecture.input_modalities } : {}),
      ...(m.architecture?.output_modalities ? { outputs: m.architecture.output_modalities } : {}),
      tools: params.includes("tools"),
      reasoning: params.includes("reasoning"),
      ...(input !== null && output !== null ? { price: { input, output } } : {}),
    });
  }
  return [...out.values()];
}

export const OPENROUTER: ModelFactsSource = {
  id: "openrouter",
  label: "OpenRouter",
  doc: "OpenRouter's public models list: context, modalities, tool calls, reasoning, price",
  async fetch(get) {
    const r = await get(OPENROUTER_URL, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${OPENROUTER_URL}: HTTP ${r.status}`);
    return openRouterFacts((await r.json()) as { data?: Model[] });
  },
};
