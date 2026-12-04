// Screenshots of the running UI, for checking a change by eye (and for agents that can't open a browser).
// Usage: node scripts/shot.mjs <url-with-?token=…> <out-dir> [route…]   e.g.  … /tmp/shots "#/" "#/board"
// Read-only: it opens pages and reads them; it never clicks anything that changes data.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const [url, out = "shots", ...routes] = process.argv.slice(2);
if (!url) throw new Error("usage: node scripts/shot.mjs <url-with-token> [out-dir] [#/route …]");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const errors = [];
for (const scheme of ["dark", "light"]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, colorScheme: scheme, deviceScaleFactor: 1 });
  let at = "";
  page.on("pageerror", (e) => errors.push(`${scheme} ${at}: ${e.message}\n  ${(e.stack ?? "").split("\n").slice(1, 4).join("\n  ")}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${scheme} ${at}: ${m.text()}`));
  await page.goto(url);
  for (const r of routes.length ? routes : ["#/"]) {
    at = r;
    await page.evaluate((h) => (location.hash = h), r);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    const name = `${scheme}-${r.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "inbox"}`;
    await page.screenshot({ path: `${out}/${name}.png` });
    if (scheme === "dark") {
      await page.setViewportSize({ width: 400, height: 860 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/${name}-phone.png` });
      await page.setViewportSize({ width: 1440, height: 960 });
    }
  }
  await page.close();
}
await browser.close();
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "no console errors");
