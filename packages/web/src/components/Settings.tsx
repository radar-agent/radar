// Settings, drawn from Radar's settings catalog (src/settings/catalog.ts, served at /api/settings): everyday settings
// up front, the rest behind "Advanced"; each a label and its control, with what it does behind a "?" so the page stays
// calm. Used for Radar's own settings (the Settings page) and each repo's (the Repos page).
import { ChevronRightIcon, CircleHelpIcon, ExternalLinkIcon, RotateCcwIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type SettingDef = {
  key: string;
  scope: "config" | "repo";
  group: string;
  label: string;
  summary: string;
  detail: string;
  kind: "number" | "toggle" | "choice" | "checks" | "text" | "list" | "command" | "json" | "managed";
  unit?: "count" | "seconds" | "minutes" | "hours" | "days" | "gb" | "percent" | "port";
  stored?: "ms";
  min?: number;
  max?: number;
  choices?: { value: string; label: string; detail: string }[];
  advanced?: boolean;
  managedAt?: { label: string; href?: string; cli?: string };
  asks: string[];
};
export type GroupDef = { id: string; scope: "config" | "repo"; title: string; blurb: string };
export type Catalog = { groups: GroupDef[]; settings: SettingDef[]; defaults: Record<string, unknown> };

const PER_MS = { seconds: 1000, minutes: 60_000, hours: 3_600_000 } as const;
const UNIT = { count: "", seconds: "seconds", minutes: "minutes", hours: "hours", days: "days", gb: "GB", percent: "%", port: "" } as const;

/** A setting's value in `values`, falling back to `defaults` (an older config lacks newer keys). */
export function read(s: SettingDef, values: Record<string, unknown>, defaults: Record<string, unknown> = {}): unknown {
  const [k, sub] = s.key.split(".") as [string, string | undefined];
  const v = values[k] ?? defaults[k];
  if (!sub) return v;
  return (v as Record<string, unknown> | undefined)?.[sub] ?? (defaults[k] as Record<string, unknown> | undefined)?.[sub];
}

/** The patch that sets `s` to `v`: a key inside an object setting (budget.dockerMaxGB) sends the whole object. */
export function patchFor(
  s: SettingDef,
  v: unknown,
  values: Record<string, unknown>,
  defaults: Record<string, unknown> = {},
): Record<string, unknown> {
  const [k, sub] = s.key.split(".") as [string, string | undefined];
  if (!sub) return { [k]: v };
  return { [k]: { ...(defaults[k] as object), ...(values[k] as object), [sub]: v } };
}

const shown = (s: SettingDef, v: unknown): string => {
  if (v === undefined || v === null) return "not set";
  if (s.kind === "toggle") return v ? "on" : "off";
  if (s.kind === "choice") return s.choices?.find((c) => c.value === v)?.label ?? String(v);
  if (s.kind === "checks" && Array.isArray(v))
    return (
      (s.choices ?? [])
        .filter((c) => v.includes(c.value))
        .map((c) => c.label)
        .join(", ") || "none"
    );
  if (s.kind === "number" && typeof v === "number")
    return `${s.stored === "ms" ? v / PER_MS[s.unit as "seconds"] : v}${UNIT[s.unit ?? "count"] ? ` ${UNIT[s.unit ?? "count"]}` : ""}`;
  if (Array.isArray(v)) return v.join(s.kind === "command" ? " " : ", ") || "none";
  return typeof v === "object" ? JSON.stringify(v) : String(v) || "empty";
};

/** The "?" beside a setting: what it does, when you'd change it, each choice, and its default. */
function Help({ s, dflt }: { s: SettingDef; dflt: unknown }) {
  return (
    <Tip
      label={
        <div className="flex flex-col gap-1.5">
          <span className="text-foreground">{s.summary}</span>
          {s.detail ? <span className="text-muted-foreground">{s.detail}</span> : null}
          {s.choices?.some((c) => c.detail) ? (
            <ul className="flex flex-col gap-0.5">
              {s.choices.map((c) => (
                <li key={c.value}>
                  <span className="text-foreground">{c.label}</span>
                  {c.detail ? <span className="text-muted-foreground">: {c.detail}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {dflt !== undefined && s.kind !== "managed" ? <span className="text-muted-foreground">Default: {shown(s, dflt)}</span> : null}
        </div>
      }
    >
      <button
        type="button"
        aria-label={`What "${s.label}" does`}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground"
      >
        <CircleHelpIcon className="size-3.5" />
      </button>
    </Tip>
  );
}

/** A text-like field that saves when you leave it or press Enter, and only when it changed. */
function Draft({
  value,
  onSave,
  render,
}: {
  value: string;
  onSave: (v: string) => void;
  render: (p: { value: string; onChange: (v: string) => void; onBlur: () => void; onKeyDown: (e: KeyboardEvent) => void }) => ReactNode;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v !== value) onSave(v);
  };
  return (
    <>
      {render({
        value: v,
        onChange: setV,
        onBlur: commit,
        onKeyDown: (e) => {
          if (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement)) (e.target as HTMLElement).blur();
          if (e.key === "Escape") setV(value);
        },
      })}
    </>
  );
}

function Control({ s, value, save, busy }: { s: SettingDef; value: unknown; save: (v: unknown) => void; busy: boolean }) {
  switch (s.kind) {
    case "toggle":
      return <Switch checked={Boolean(value)} disabled={busy} onCheckedChange={(on) => save(on)} aria-label={s.label} />;
    case "choice":
      return (
        <NativeSelect
          className="w-full sm:w-64"
          value={String(value ?? "")}
          disabled={busy}
          onChange={(e) => save(e.target.value)}
          aria-label={s.label}
        >
          {s.choices?.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      );
    case "checks":
      return <Checks s={s} value={Array.isArray(value) ? (value as string[]) : []} save={save} busy={busy} />;
    case "number": {
      const per = s.stored === "ms" ? PER_MS[s.unit as "seconds"] : 1;
      const shownValue = typeof value === "number" ? String(Math.round((value / per) * 100) / 100) : "";
      return (
        <div className="flex items-center gap-2">
          <Draft
            value={shownValue}
            onSave={(v) => {
              const n = Number(v);
              if (v !== "" && Number.isFinite(n)) save(Math.round(n * per));
            }}
            render={(p) => (
              <Input
                type="number"
                inputMode="decimal"
                className="w-28 text-right"
                min={s.min}
                max={s.max}
                value={p.value}
                onChange={(e) => p.onChange(e.target.value)}
                onBlur={p.onBlur}
                onKeyDown={p.onKeyDown}
                disabled={busy}
                aria-label={s.label}
              />
            )}
          />
          {UNIT[s.unit ?? "count"] ? <span className="text-sm text-muted-foreground">{UNIT[s.unit ?? "count"]}</span> : null}
        </div>
      );
    }
    case "text":
    case "list":
    case "command": {
      const text = Array.isArray(value) ? value.join(s.kind === "command" ? " " : ", ") : String(value ?? "");
      return (
        <Draft
          value={text}
          onSave={(v) =>
            save(
              s.kind === "list"
                ? v
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean)
                : v.trim(),
            )
          }
          render={(p) => (
            <Input
              className={cn("w-full sm:w-64", s.kind !== "text" && "font-mono text-xs")}
              value={p.value}
              placeholder={s.kind === "list" ? "comma-separated" : "empty"}
              onChange={(e) => p.onChange(e.target.value)}
              onBlur={p.onBlur}
              onKeyDown={p.onKeyDown}
              disabled={busy}
              aria-label={s.label}
            />
          )}
        />
      );
    }
    case "json":
      return <JsonField s={s} value={value} save={save} busy={busy} />;
    case "managed":
      return s.managedAt?.href ? (
        <Button asChild variant="outline" size="sm">
          <a href={s.managedAt.href}>
            {s.managedAt.label} <ExternalLinkIcon />
          </a>
        </Button>
      ) : (
        <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          {s.managedAt?.cli ?? s.managedAt?.label}
        </code>
      );
  }
}

/** Some of a setting's choices, one checkbox each; the last one checked can't be unchecked. */
export function Checks({
  s,
  value,
  save,
  busy,
}: {
  s: Pick<SettingDef, "key" | "label" | "choices">;
  value: string[];
  save: (v: string[]) => void;
  busy: boolean;
}) {
  return (
    <fieldset className="m-0 flex flex-wrap items-center gap-x-4 gap-y-2 border-0 p-0" aria-label={s.label}>
      {(s.choices ?? []).map((c) => {
        const on = value.includes(c.value);
        const id = `${s.key}-${c.value}`;
        return (
          <label key={c.value} htmlFor={id} className="flex items-center gap-1.5 text-sm">
            <Checkbox
              id={id}
              checked={on}
              disabled={busy || (on && value.length === 1)}
              onCheckedChange={(v) =>
                save((s.choices ?? []).map((x) => x.value).filter((x) => (x === c.value ? v === true : value.includes(x))))
              }
            />
            {c.label}
          </label>
        );
      })}
    </fieldset>
  );
}

/** JSON, for the few settings with no simpler shape: shown compact, edited on request. */
function JsonField({ s, value, save, busy }: { s: SettingDef; value: unknown; save: (v: unknown) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [bad, setBad] = useState("");
  if (!open)
    return (
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">{JSON.stringify(value ?? null)}</code>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setText(JSON.stringify(value ?? null, null, 2));
            setBad("");
            setOpen(true);
          }}
        >
          Edit
        </Button>
      </div>
    );
  return (
    <div className="flex w-full flex-col gap-2">
      <Textarea className="min-h-28 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} aria-label={s.label} />
      {bad ? <span className="text-xs text-destructive">{bad}</span> : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            try {
              save(JSON.parse(text));
              setOpen(false);
            } catch (e) {
              setBad(`Not valid JSON: ${(e as Error).message}`);
            }
          }}
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Row({
  s,
  values,
  defaults,
  onSave,
  busy,
}: {
  s: SettingDef;
  values: Record<string, unknown>;
  defaults: Record<string, unknown>;
  onSave: (patch: Record<string, unknown>) => void;
  busy: boolean;
}) {
  const value = read(s, values, defaults);
  const dflt = s.scope === "config" ? read(s, {}, defaults) : undefined;
  const changed = dflt !== undefined && s.kind !== "managed" && s.kind !== "json" && JSON.stringify(value) !== JSON.stringify(dflt);
  const wide = s.kind === "json";
  return (
    <div
      className={cn(
        "flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        wide && "sm:flex-col sm:items-stretch",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="text-sm text-heading">{s.label}</span>
        <Help s={s} dflt={dflt} />
        {changed ? (
          <Tip label={`Back to the default (${shown(s, dflt)})`}>
            <button
              type="button"
              aria-label={`Reset ${s.label}`}
              disabled={busy}
              onClick={() => onSave(patchFor(s, dflt, values, defaults))}
              className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <RotateCcwIcon className="size-3" />
            </button>
          </Tip>
        ) : null}
      </div>
      <div className={cn("flex shrink-0 sm:justify-end", wide && "sm:justify-start")}>
        <Control s={s} value={value} busy={busy} save={(v) => onSave(patchFor(s, v, values, defaults))} />
      </div>
    </div>
  );
}

function Group({
  g,
  settings,
  ...p
}: {
  g: GroupDef;
  settings: SettingDef[];
  values: Record<string, unknown>;
  defaults: Record<string, unknown>;
  onSave: (patch: Record<string, unknown>) => void;
  busy: boolean;
  flat?: boolean;
}) {
  return (
    <section className={cn(!p.flat && "rounded-lg border bg-card px-4 py-3 sm:px-5")}>
      <div className="flex items-baseline gap-1.5">
        <h2 className="font-heading text-base text-heading">{g.title}</h2>
        <Tip label={g.blurb}>
          <button
            type="button"
            aria-label={`About ${g.title}`}
            className="inline-flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <CircleHelpIcon className="size-3.5" />
          </button>
        </Tip>
      </div>
      <div className="divide-y">
        {settings.map((s) => (
          <Row key={s.key} s={s} {...p} />
        ))}
      </div>
    </section>
  );
}

/** Every setting of one scope: everyday ones in their groups, the rest behind Advanced; a query shows every match. */
export function SettingsSections({
  catalog,
  scope,
  values,
  onSave,
  busy,
  query = "",
  columns,
}: {
  catalog: Catalog;
  scope: "config" | "repo";
  values: Record<string, unknown>;
  onSave: (patch: Record<string, unknown>) => void;
  busy: boolean;
  query?: string;
  columns?: boolean;
}) {
  const [advanced, setAdvanced] = useState(false);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (s: SettingDef) =>
    words.every((w) => `${s.label} ${s.summary} ${s.detail} ${s.key} ${s.asks.join(" ")}`.toLowerCase().includes(w));
  const all = catalog.settings.filter((s) => s.scope === scope && matches(s));
  const groups = catalog.groups.filter((g) => g.scope === scope);
  const p = { values, defaults: scope === "config" ? catalog.defaults : {}, onSave, busy };
  const block = (pick: (s: SettingDef) => boolean, flat?: boolean) =>
    groups.map((g) => {
      const here = all.filter((s) => s.group === g.id && pick(s));
      return here.length ? <Group key={g.id} g={g} settings={here} flat={flat} {...p} /> : null;
    });
  if (words.length)
    return all.length ? (
      <div className="flex flex-col gap-4">{block(() => true)}</div>
    ) : (
      <p className="text-sm text-muted-foreground">No setting matches “{query}”.</p>
    );
  const nAdvanced = all.filter((s) => s.advanced).length;
  // Cards of different heights flow into columns (no gaps under the short ones); a repo's groups simply stack.
  const layout = columns ? "gap-4 lg:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid" : "flex flex-col gap-3";
  return (
    <div className="flex flex-col gap-2">
      <div className={layout}>{block((s) => !s.advanced, !columns && scope === "repo")}</div>
      {nAdvanced ? (
        <div>
          <button
            type="button"
            onClick={() => setAdvanced((o) => !o)}
            aria-expanded={advanced}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ChevronRightIcon className={cn("size-4 transition-transform", advanced && "rotate-90")} />
            Advanced ({nAdvanced})
          </button>
          {advanced ? <div className={cn("mt-3", layout)}>{block((s) => Boolean(s.advanced), !columns && scope === "repo")}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
