// Styles: design tokens in the W3C Design Tokens (DTCG) format, one file per style (<home>/styles/<name>.tokens.json,
// or the app's defaults). Code turns them into CSS variables; renderers use the variables. A `dark` group inside a
// group holds that group's dark-mode values. Aliases ({color.surface}) resolve to the token they name.
import type { Home } from "../lib/home.ts";
import { listLayered, readLayered } from "../lib/layers.ts";

export class StyleError extends Error {
  override name = "StyleError";
}

type Token = { $type?: string; $value: unknown };
export type Group = { [k: string]: Group | Token | string | undefined };
export type Flat = Map<string, { type: string; value: unknown }>;

export function loadTokens(home: Home, name: string): Group {
  const text = readLayered(home, "styles", `${name}.tokens.json`);
  if (text === null) throw new StyleError(`no style ${name} (radar style list)`);
  try {
    return JSON.parse(text) as Group;
  } catch (e) {
    throw new StyleError(`style ${name}: not valid JSON: ${(e as Error).message}`);
  }
}

export const listStyles = (home: Home) =>
  listLayered(home, "styles", { ext: ".tokens.json" }).map((s) => ({ name: s.name, layer: s.layer }));

/** Every token as a dotted path, with `$type` inherited from its group, splitting off `dark` groups. */
export function flatten(g: Group): { light: Flat; dark: Flat } {
  const light: Flat = new Map();
  const dark: Flat = new Map();
  const walk = (node: Group, path: string[], type: string | undefined, isDark: boolean) => {
    const t = (node.$type as string | undefined) ?? type;
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("$") || v === undefined || typeof v !== "object") continue;
      if ("$value" in v)
        (isDark ? dark : light).set([...path, k].join("."), { type: (v as Token).$type ?? t ?? "unknown", value: (v as Token).$value });
      else if (k === "dark") walk(v as Group, path, t, true);
      else walk(v as Group, [...path, k], t, isDark);
    }
  };
  walk(g, [], undefined, false);
  return { light, dark };
}

function resolve(path: string, flat: Flat, fallback: Flat, seen: string[] = []): unknown {
  const t = flat.get(path) ?? fallback.get(path);
  if (!t) throw new StyleError(`token {${path}} doesn't exist${seen.length ? ` (via ${seen.join(" -> ")})` : ""}`);
  const v = t.value;
  if (typeof v === "string" && /^\{[^}]+\}$/.test(v)) {
    const target = v.slice(1, -1);
    if (seen.includes(target)) throw new StyleError(`token alias loop: ${[...seen, path, target].join(" -> ")}`);
    return resolve(target, flat, fallback, [...seen, path]);
  }
  return v;
}

function cssValue(type: string, v: unknown): string {
  if (Array.isArray(v)) return v.map((f) => (/[\s]/.test(String(f)) && !/^["']/.test(String(f)) ? `"${f}"` : String(f))).join(", ");
  if (type === "dimension" && typeof v === "object" && v && "value" in v) {
    const d = v as unknown as { value: number; unit: string };
    return `${d.value}${d.unit}`;
  }
  return String(v);
}

const varName = (path: string) => `--${path.replace(/\./g, "-")}`;

/** CSS custom properties for a style: `:root { --color-text: … }`, plus a dark-mode block when it has dark tokens. */
export function toCss(g: Group): string {
  const { light, dark } = flatten(g);
  const decl = (flat: Flat, fallback: Flat) =>
    [...flat.entries()].map(([p, t]) => `  ${varName(p)}: ${cssValue(t.type, resolve(p, flat, fallback))};`).join("\n");
  let css = `:root {\n${decl(light, light)}\n}\n`;
  if (dark.size) css += `@media (prefers-color-scheme: dark) {\n  :root {\n${decl(dark, light).replace(/^/gm, "  ")}\n  }\n}\n`;
  return css;
}

/** Throws unless the style defines the tokens the renderers rely on. */
export function checkStyle(g: Group): void {
  const { light } = flatten(g);
  const need = ["color.text", "color.background", "color.accent", "font.body"];
  const missing = need.filter((p) => !light.has(p));
  if (missing.length) throw new StyleError(`the style is missing ${missing.join(", ")}`);
  toCss(g); // resolves every alias, so a broken one fails here
}

/** The web UI's theme: a style's tokens mapped onto the variable names its components use (the shadcn/ui set:
 * --background, --primary, --muted-foreground, …), plus fonts and radius. Light values on :root, dark ones under
 * prefers-color-scheme and [data-theme=dark] (the page's own light/dark switch wins over the system). */
export function toThemeCss(g: Group): string {
  const { light, dark } = flatten(g);
  const get = (flat: Flat, p: string): string | undefined => {
    const t = flat.get(p) ?? light.get(p);
    return t ? cssValue(t.type, resolve(p, flat, light)) : undefined;
  };
  const colors = (flat: Flat) => {
    const c = (p: string) => get(flat, `color.${p}`);
    const text = c("text") ?? "#222";
    const bg = c("background") ?? "#fff";
    const surface = c("surface") ?? bg;
    const heading = c("heading") ?? text;
    const muted = c("muted") ?? text;
    const border = c("border") ?? muted;
    const accent = c("accent") ?? text;
    const code = c("code-bg") ?? surface;
    const danger = c("danger") ?? "#e5484d";
    // Optional roles a style may set apart; without them each falls back to the colour it shared before.
    const popover = c("popover") ?? surface;
    const accentBg = c("accent-bg") ?? `color-mix(in oklab, ${accent} 14%, ${surface})`;
    // Series colours for charts (color.chart.1…8), in order; a style without them gets none, and charts use the accent.
    const charts = Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => {
        const v = c(`chart.${n}`);
        return v ? [[`chart-${n}`, v]] : [];
      }),
    );
    // Status colours (color.status.*) for the work graph; a style without them gets the UI's fallbacks (index.css).
    const status = Object.fromEntries(
      ["queued", "working", "waiting", "done", "failed"].flatMap((k) => {
        const v = c(`status.${k}`);
        return v ? [[`status-${k}`, v]] : [];
      }),
    );
    return {
      background: bg,
      foreground: text,
      heading,
      card: surface,
      "card-foreground": text,
      popover,
      "popover-foreground": text,
      primary: accent,
      "primary-foreground": c("accent-text") ?? "#fff",
      secondary: c("secondary") ?? code,
      "secondary-foreground": heading,
      muted: c("muted-bg") ?? code,
      "muted-foreground": muted,
      accent: accentBg,
      "accent-foreground": c("accent-bg-text") ?? heading,
      destructive: danger,
      border,
      input: border,
      ring: c("ring") ?? accent,
      "code-bg": code,
      sidebar: c("sidebar") ?? surface,
      ...charts,
      ...status,
    };
  };
  const block = (vars: Record<string, string>) =>
    Object.entries(vars)
      .map(([k, v]) => `  --${k}: ${v};`)
      .join("\n");
  const shared: Record<string, string> = {
    "r-font-body": get(light, "font.body") ?? "system-ui, sans-serif",
    "r-font-heading": get(light, "font.heading") ?? get(light, "font.body") ?? "system-ui, sans-serif",
    "r-font-code": get(light, "font.mono") ?? "ui-monospace, monospace",
    "r-weight-body": get(light, "weight.body") ?? "400",
    "r-weight-heading": get(light, "weight.heading") ?? "600",
    radius: get(light, "radius.base") ?? "0.5rem",
  };
  const lightVars = block({ ...colors(light), ...shared });
  let css = `:root {\n${lightVars}\n  color-scheme: light;\n}\n`;
  if (dark.size) {
    const d = block(colors(dark));
    css += `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n${d.replace(/^/gm, "  ")}\n    color-scheme: dark;\n  }\n}\n`;
    css += `:root[data-theme="dark"] {\n${d}\n  color-scheme: dark;\n}\n`;
  }
  css += `:root[data-theme="light"] {\n${block(colors(light))}\n  color-scheme: light;\n}\n`;
  return css;
}
