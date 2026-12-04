// Fonts the bundled styles name, shipped with the app so they work offline. Registered under the plain family names
// the style tokens use ("Inter", not "Inter Variable"); a style naming a font you've installed gets yours.
import archivo from "@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2?url";
import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import mono from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";

for (const [family, url] of [
  ["Inter", inter],
  ["Archivo", archivo],
  ["JetBrains Mono", mono],
] as const) {
  const f = new FontFace(family, `url(${url}) format("woff2")`, { weight: "100 900", display: "swap" });
  document.fonts.add(f);
  f.load().catch(() => {});
}
