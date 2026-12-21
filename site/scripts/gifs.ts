// The README's animations, recorded from the site's own interactive components, so they show what the site shows:
//
//   pnpm --dir site dev                      # in another terminal
//   pnpm --dir site gifs [--url http://localhost:5173] [--only replay,compare] [--out <dir>]
//
// Each GIF is one component on the landing page (found by its data-capture attribute), driven on Playwright's fake
// clock: the page's timers move only when the script moves them, so every frame is the same on every machine. Frames
// that don't change are merged, and each frame keeps only the pixels that changed (the rest transparent), so a GIF
// stays small. Written to assets/docs/gifs/ (or --out).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import gifenc from "gifenc";
import { chromium, type Locator, type Page } from "playwright-core";

const { applyPalette, GIFEncoder, quantize } = gifenc;

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = opt("url") ?? "http://localhost:5173";
const OUT = resolve(opt("out") ?? join(HERE, "..", "..", "assets", "docs", "gifs"));
const ONLY = opt("only")?.split(",");

type Frame = { rgba: Uint8Array; delay: number };

/** A PNG screenshot as RGBA: 8-bit, RGB or RGBA, not interlaced, which is what Chromium writes. */
function decodePng(png: Buffer): { width: number; height: number; rgba: Uint8Array } {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("only 8-bit, non-interlaced PNGs");
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (!channels) throw new Error("only RGB or RGBA PNGs");
    } else if (type === "IDAT") idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      const v = line[x];
      let p: number;
      if (filter === 0) p = v;
      else if (filter === 1) p = v + a;
      else if (filter === 2) p = v + b;
      else if (filter === 3) p = v + ((a + b) >> 1);
      else {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      cur[x] = p & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o] = cur[x * channels];
      out[o + 1] = cur[x * channels + 1];
      out[o + 2] = cur[x * channels + 2];
      out[o + 3] = 255;
    }
    prev.set(cur);
  }
  return { width, height, rgba: out };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/** Records frames of one element, merging a frame that didn't change into the one before. */
class Recorder {
  frames: Frame[] = [];
  width = 0;
  height = 0;
  private page: Page;
  private el: Locator;
  constructor(page: Page, el: Locator) {
    this.page = page;
    this.el = el;
  }
  async snap(delay: number): Promise<void> {
    const box = await this.el.boundingBox();
    if (!box) throw new Error("the element isn't on the page");
    if (!this.width) {
      this.width = Math.round(box.width);
      this.height = Math.round(box.height);
    }
    const png = await this.page.screenshot({
      clip: { x: Math.round(box.x), y: Math.round(box.y), width: this.width, height: this.height },
    });
    const { rgba } = decodePng(png);
    const last = this.frames.at(-1);
    if (last && same(last.rgba, rgba)) last.delay += delay;
    else this.frames.push({ rgba, delay });
  }
}

function writeGif(file: string, rec: Recorder): number {
  const { frames, width, height } = rec;
  const sample = frames.filter((_, i) => i % Math.max(1, Math.floor(frames.length / 24)) === 0);
  const all = new Uint8Array(sample.reduce((n, f) => n + f.rgba.length, 0));
  let at = 0;
  for (const f of sample) {
    all.set(f.rgba, at);
    at += f.rgba.length;
  }
  const palette = quantize(all, 255);
  const clear = palette.length;
  palette.push([0, 0, 0]);
  const gif = GIFEncoder();
  let prev: Uint8Array | null = null;
  for (const f of frames) {
    const index = applyPalette(f.rgba, palette.slice(0, clear));
    const shown = index.slice();
    if (prev) for (let i = 0; i < index.length; i++) if (index[i] === prev[i]) index[i] = clear;
    gif.writeFrame(index, width, height, {
      palette: prev ? undefined : palette,
      delay: Math.max(20, Math.round(f.delay)),
      transparent: Boolean(prev),
      transparentIndex: clear,
      dispose: 1,
    });
    prev = shown;
  }
  gif.finish();
  const bytes = gif.bytes();
  writeFileSync(file, bytes);
  return bytes.length;
}

/** Lets React render what the last timers changed: its scheduler runs on real time, which the fake clock doesn't move.
 *  After a click, long enough for the components' colour transitions (150 ms) to finish too. */
const settle = (page: Page, ms = 40) => page.waitForTimeout(ms);

async function open(page: Page, capture: string): Promise<Locator> {
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  const el = page.locator(`[data-capture="${capture}"]`);
  await el.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -40));
  await settle(page);
  return el;
}

type Shot = (page: Page) => Promise<Recorder>;

const SHOTS: Record<string, Shot> = {
  async replay(page) {
    // The run's finished height first, so every frame is the same size.
    let el = await open(page, "replay");
    for (let i = 0; i < 80 && !(await el.textContent())?.includes("ended:"); i++) {
      await page.clock.runFor(1000);
      await settle(page);
    }
    const full = await el.locator("ol").evaluate((o) => o.scrollHeight);
    el = await open(page, "replay");
    await page.addStyleTag({ content: `[data-capture="replay"] ol { min-height: ${full}px !important; }` });
    await settle(page);
    const rec = new Recorder(page, el);
    const STEP = 120;
    for (let t = 0; t < 60_000; t += STEP) {
      await page.clock.runFor(STEP);
      await settle(page);
      await rec.snap(STEP);
      if ((await el.textContent())?.includes("ended:")) break;
    }
    const last = rec.frames.at(-1);
    if (last) last.delay += 4000;
    return rec;
  },
  async checkpoints(page) {
    const el = await open(page, "checkpoints");
    const rec = new Recorder(page, el);
    await rec.snap(2200);
    for (const preset of ["Hands on", "Hands off", "Radar's defaults"]) {
      await el.getByRole("button", { name: preset }).click();
      await page.mouse.move(0, 0);
      await settle(page, 400);
      await rec.snap(2600);
    }
    return rec;
  },
  async compare(page) {
    const el = await open(page, "compare");
    const rec = new Recorder(page, el);
    await rec.snap(2200);
    for (const [v, ms] of [
      ["2", 3200],
      ["4", 3200],
      ["3", 2200],
    ] as const) {
      await el.locator("#compare-limit").fill(v);
      await el.locator("#compare-limit").blur();
      await settle(page, 400);
      await rec.snap(ms);
    }
    return rec;
  },
  async plugs(page) {
    const el = await open(page, "plugs");
    const rec = new Recorder(page, el);
    await rec.snap(2000);
    for (const name of ["Services and MCP servers", "Plugins", "AI coding tools", "Modules", "Workflow steps"]) {
      await el.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await page.mouse.move(0, 0);
      await settle(page, 400);
      await rec.snap(2000);
    }
    return rec;
  },
};

/** The newest Chromium headless shell Playwright has downloaded, when the one this playwright-core wants isn't there. */
function chromiumPath(): string | undefined {
  if (existsSync(chromium.executablePath())) return undefined;
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    (process.platform === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright") : join(homedir(), ".cache", "ms-playwright"));
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium_headless_shell-\d+$/.test(d)) : [];
  for (const d of dirs.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))) {
    for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-headless-shell-linux64"]) {
      const p = join(cache, d, sub, "chrome-headless-shell");
      if (existsSync(p)) return p;
    }
  }
  throw new Error("no Chromium for Playwright: run pnpm --dir site exec playwright-core install chromium-headless-shell");
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: chromiumPath() });
try {
  for (const [name, shot] of Object.entries(SHOTS)) {
    if (ONLY && !ONLY.includes(name)) continue;
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark", reducedMotion: "no-preference" });
    await page.clock.install({ time: new Date("2026-11-20T09:12:00Z") });
    const rec = await shot(page);
    const size = writeGif(join(OUT, `${name}.gif`), rec);
    console.log(`${name}.gif: ${rec.frames.length} frames, ${rec.width}x${rec.height}, ${Math.round(size / 1024)} KB`);
    await page.close();
  }
} finally {
  await browser.close();
}
