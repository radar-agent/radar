// The web UI's theme (/theme.css) from a style's tokens: Radar's own style is the docs site's look, and a style
// without the optional roles keeps working.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Group, toThemeCss } from "../src/styles/tokens.ts";

const radar = JSON.parse(readFileSync(new URL("../defaults/styles/radar.tokens.json", import.meta.url), "utf8")) as Group;
const block = (css: string, selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)));

test("radar's style gives the UI the docs site's colours, its own roles and a chart palette, light and dark", () => {
  const css = toThemeCss(radar);
  const light = block(css, ":root");
  const dark = block(css, ':root[data-theme="dark"]');
  for (const [k, v] of [
    ["background", "#f6f8f7"],
    ["card", "#ffffff"],
    ["primary", "#0a7a45"],
    ["muted", "#eceff0"],
    ["secondary", "#edf2ef"],
    ["accent", "#e3f3ea"],
    ["accent-foreground", "#0a5c35"],
    ["sidebar", "#f6f8f7"],
    ["chart-1", "#257de0"],
    ["chart-8", "#ec4647"],
    ["status-working", "#b27600"],
    ["status-failed", "#d03a3a"],
  ])
    assert.match(light, new RegExp(`--${k}: ${v};`), `light ${k}`);
  for (const [k, v] of [
    ["background", "#0e0f0f"],
    ["primary", "#4be592"],
    ["heading", "#f3f6f4"],
    ["border", "#262a2a"],
    ["ring", "#21cc76"],
    ["chart-6", "#0aac23"],
    ["status-done", "#3fd683"],
  ])
    assert.match(dark, new RegExp(`--${k}: ${v};`), `dark ${k}`);
  assert.match(light, /--r-font-heading: Archivo, Inter/);
});

test("a style without the optional roles falls back to the colours they shared, and gets no chart colours", () => {
  const plain: Group = {
    color: {
      text: { $type: "color", $value: "#222222" },
      background: { $type: "color", $value: "#ffffff" },
      surface: { $type: "color", $value: "#f5f5f5" },
      accent: { $type: "color", $value: "#0b5e35" },
      "code-bg": { $type: "color", $value: "#eeeeee" },
    },
  } as unknown as Group;
  const light = block(toThemeCss(plain), ":root");
  assert.match(light, /--muted: #eeeeee;/);
  assert.match(light, /--secondary: #eeeeee;/);
  assert.match(light, /--popover: #f5f5f5;/);
  assert.match(light, /--sidebar: #f5f5f5;/);
  assert.match(light, /--accent: color-mix\(in oklab, #0b5e35 14%, #f5f5f5\);/);
  assert.doesNotMatch(light, /--chart-1/);
  assert.doesNotMatch(light, /--status-/);
});
