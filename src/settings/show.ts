// `radar settings [words…] [--all] [--repo R]`: the settings catalog (catalog.ts) with each setting's current value and
// the command that changes it. Words narrow it to the settings that answer them ("open prs as drafts"), so the lead
// can find the setting behind what the person asked for.
import { type Config, DEFAULT_CONFIG } from "../lib/config.ts";
import type { Repo } from "../pool/repos.ts";
import { findSettings, GROUPS, type Scope, SETTINGS, type Setting } from "./catalog.ts";

/** A setting's value as a person reads it: ms in the unit it's shown in, choices by their label. */
export function shown(s: Setting, v: unknown): string {
  if (v === undefined || v === null || v === "") return s.kind === "toggle" ? "off" : "(not set)";
  if (s.kind === "toggle") return v ? "on" : "off";
  if (s.kind === "choice") return s.choices?.find((c) => c.value === v)?.label ?? String(v);
  if (s.kind === "number" && typeof v === "number") {
    const n = s.stored === "ms" ? v / { seconds: 1000, minutes: 60_000, hours: 3_600_000 }[s.unit as "seconds"] : v;
    const unit = { count: "", seconds: " s", minutes: " min", hours: " h", days: " days", gb: " GB", percent: "%", port: "" }[
      s.unit ?? "count"
    ];
    return `${Number.isInteger(n) ? n : n.toFixed(1)}${unit}`;
  }
  if (s.kind === "command" && Array.isArray(v)) return v.join(" ");
  if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ") : "(none)";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** The value of `s` in a config or repo; for the config, the default where it's missing (an older config.json). */
export function settingValue(s: Setting, from: Record<string, unknown>): unknown {
  const [k, sub] = s.key.split(".") as [string, string | undefined];
  const dflt = s.scope === "config" ? (DEFAULT_CONFIG as unknown as Record<string, unknown>)[k] : undefined;
  const v = from[k] ?? dflt;
  if (!sub) return v;
  return (v as Record<string, unknown> | undefined)?.[sub] ?? (dflt as Record<string, unknown> | undefined)?.[sub];
}

/** The command that sets `s` (for a repo, on `repo`). */
export function howToSet(s: Setting, repo?: string, cfg?: Config): string {
  if (s.kind === "managed") return s.managedAt?.cli ?? `on the ${s.managedAt?.label}`;
  const placeholder =
    s.kind === "choice"
      ? (s.choices ?? []).map((c) => c.value).join("|")
      : s.kind === "toggle"
        ? "true|false"
        : s.stored === "ms"
          ? "<ms>"
          : "<value>";
  const [k, sub] = s.key.split(".");
  if (sub && cfg)
    return `radar patch config config --${k} '${JSON.stringify({ ...(DEFAULT_CONFIG[k as keyof Config] as object), ...(cfg[k as keyof Config] as object), [sub]: "…" }).replace('"…"', "<n>")}'`;
  return s.scope === "repo"
    ? `radar patch repo ${repo ?? "<repo>"} --${k} ${placeholder}`
    : `radar patch config config --${k} ${placeholder}`;
}

export function printSettings(o: { words: string[]; all: boolean; cfg: Config; repo?: Repo }): string {
  const scope: Scope = o.repo ? "repo" : "config";
  const q = o.words.join(" ");
  const list = q
    ? findSettings(q).filter((s) => !o.repo || s.scope === "repo")
    : SETTINGS.filter((s) => s.scope === scope && (o.all || !s.advanced));
  if (!list.length)
    return `No setting matches "${q}". radar settings --all lists them all${scope === "config" ? "; radar settings --repo <repo> a repo's" : ""}.`;
  const lines: string[] = [];
  for (const g of GROUPS) {
    const here = list.filter((s) => s.group === g.id);
    if (!here.length) continue;
    lines.push(`${g.title}${g.scope === "repo" ? ` (per repo${o.repo ? `: ${o.repo.name}` : ""})` : ""}`);
    for (const s of here) {
      const from =
        s.scope === "repo" ? (o.repo as unknown as Record<string, unknown> | undefined) : (o.cfg as unknown as Record<string, unknown>);
      const value = s.kind === "managed" ? "" : from ? ` = ${shown(s, settingValue(s, from))}` : "";
      lines.push(
        `  ${s.label} [${s.key}]${value}${s.advanced ? "  (advanced)" : ""}${s.personOnly ? "  (the person's to change)" : ""}`,
        `    ${s.summary}`,
      );
      if (q && s.detail) lines.push(`    ${s.detail}`);
      if (q && s.choices) for (const c of s.choices) lines.push(`      ${c.value}: ${c.label}${c.detail ? `. ${c.detail}` : ""}`);
      lines.push(`    set: ${howToSet(s, o.repo?.name, o.cfg)}`);
    }
    lines.push("");
  }
  if (!q && !o.all)
    lines.push(
      "Everyday settings only: --all adds the advanced ones; radar settings --repo <repo> shows a repo's; words find one (radar settings open prs as drafts).",
    );
  return lines.join("\n").trimEnd();
}
