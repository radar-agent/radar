import { Children, isValidElement, type ReactElement, type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";
import harnesses from "../../.generated/harnesses.json";

// The harness selector. The list comes from Radar's code (scripts/docs/generate.ts reads ADAPTERS), so a new adapter
// fails the build until every selector covers it. No harness is chosen until the reader picks one; the choice is kept
// in localStorage and shared by every selector on the site. Every variant is always in the HTML (so search, deep
// links and readers without JavaScript see them all); before a choice they're all shown, labelled.

export type HarnessInfo = (typeof harnesses)[number];
export const HARNESSES: HarnessInfo[] = harnesses;
const KEY = "radar-harness";
const EVENT = "radar-harness";

function readChoice(): string | null {
  try {
    const v = localStorage.getItem(KEY);
    return v && HARNESSES.some((h) => h.name === v) ? v : null;
  } catch {
    return null;
  }
}

export function chooseHarness(name: string) {
  try {
    localStorage.setItem(KEY, name);
  } catch {}
  window.dispatchEvent(new CustomEvent(EVENT, { detail: name }));
}

export function useHarness(): [string | null, (name: string) => void] {
  const [choice, setChoice] = useState<string | null>(null);
  useEffect(() => {
    setChoice(readChoice());
    const onChoice = (e: Event) => setChoice((e as CustomEvent<string>).detail);
    const onStorage = (e: StorageEvent) => e.key === KEY && setChoice(readChoice());
    window.addEventListener(EVENT, onChoice);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT, onChoice);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return [choice, chooseHarness];
}

const info = (name: string): HarnessInfo => {
  const h = HARNESSES.find((x) => x.name === name);
  if (!h) throw new Error(`<Harness name="${name}">: Radar has no harness ${name} (it has ${HARNESSES.map((x) => x.name).join(", ")})`);
  return h;
};

export function SupportBadge({ support }: { support: string }) {
  return (
    <span className="rounded-full border border-fd-border px-2 py-0.5 font-mono text-[0.65rem] uppercase tracking-wider text-fd-muted-foreground">
      {support}
    </span>
  );
}

/** The row of harness buttons. */
function Picker({ choice, label = "Your agent" }: { choice: string | null; label?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-fd-border px-3 py-2" role="radiogroup" aria-label={label}>
      <span className="plot-label mr-1 text-fd-muted-foreground">{label}</span>
      {HARNESSES.map((h) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control: buttons in the ARIA radio pattern, styled as one
        <button
          key={h.name}
          type="button"
          role="radio"
          aria-checked={choice === h.name}
          onClick={() => chooseHarness(h.name)}
          className={`rounded-md border px-2.5 py-1 text-sm transition-colors ${
            choice === h.name
              ? "border-fd-primary bg-fd-primary/10 text-fd-foreground"
              : "border-fd-border text-fd-muted-foreground hover:text-fd-foreground"
          }`}
        >
          {h.label}
        </button>
      ))}
      {choice === null ? <span className="text-xs text-fd-muted-foreground">Choose one to see only its steps.</span> : null}
    </div>
  );
}

/** One harness's block inside <HarnessTabs>. */
export function Harness({ children }: { name: string; children: ReactNode }) {
  return <>{children}</>;
}

/** Harness-specific steps: one <Harness name="…"> per harness Radar has. */
export function HarnessTabs({ children }: { children: ReactNode }) {
  const [choice] = useHarness();
  const blocks = Children.toArray(children).filter(
    (c): c is ReactElement<{ name: string; children: ReactNode }> =>
      isValidElement(c) && typeof (c.props as { name?: unknown }).name === "string",
  );
  const names = blocks.map((b) => info(b.props.name).name);
  const missing = HARNESSES.filter((h) => !names.includes(h.name));
  if (missing.length) throw new Error(`<HarnessTabs> needs a <Harness> block for ${missing.map((m) => m.name).join(", ")}`);

  return (
    <div className="not-prose my-6 overflow-hidden rounded-xl border border-fd-border bg-fd-card">
      <Picker choice={choice} />
      {blocks.map((b) => {
        const h = info(b.props.name);
        const shown = choice === null || choice === h.name;
        return (
          <section
            key={h.name}
            hidden={!shown}
            data-harness={h.name}
            className="prose px-3 py-1 sm:px-4 [&+section]:border-t [&+section]:border-fd-border"
          >
            {choice === null ? <p className="plot-label !mb-0 !mt-3 text-fd-primary">With {h.label}</p> : null}
            {b.props.children}
          </section>
        );
      })}
    </div>
  );
}

/** The quickstart's chooser: one card per harness, each linking to its own page. */
export function HarnessPicker({ current }: { current?: string }) {
  const [choice] = useHarness();
  const active = current ?? choice;
  return (
    <div className="not-prose my-6 grid gap-3 sm:grid-cols-3">
      {HARNESSES.map((h) => (
        <Link
          key={h.name}
          to={`/docs/quickstart/${h.slug}`}
          onClick={() => chooseHarness(h.name)}
          className={`group flex flex-col gap-2 rounded-xl border p-4 transition-colors ${
            active === h.name ? "border-fd-primary bg-fd-primary/5" : "border-fd-border bg-fd-card hover:border-fd-primary/60"
          }`}
        >
          <span className="flex items-center justify-between gap-2">
            <span className="font-heading font-semibold text-fd-foreground">{h.label}</span>
            <SupportBadge support={h.support} />
          </span>
          <span className="text-sm text-fd-muted-foreground">{h.blurb}</span>
        </Link>
      ))}
    </div>
  );
}

/** On a harness's own quickstart page: remember the choice, so every other page follows it. */
export function RememberHarness({ name }: { name: string }) {
  useEffect(() => {
    info(name);
    chooseHarness(name);
  }, [name]);
  return null;
}
