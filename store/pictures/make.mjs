#!/usr/bin/env node
// Generates App Store and Google Play screenshots, Google Play feature graphic,
// and Google Play app icon from the built offline demo (`app/dist-demo`).
//
// Usage:
//   npm --prefix app run build:demo
//   node store/pictures/make.mjs
//
// Output is written to store/pictures/out/ (gitignored).
// Requires Playwright with Chromium (installed in app/node_modules).

import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const distDemoDir = join(repoRoot, "app", "dist-demo");
const outDir = join(here, "out");
const androidIconSrc = join(repoRoot, "assets", "icons", "android", "playstore-icon.png");

const requireFromApp = createRequire(join(repoRoot, "app", "package.json"));
const { chromium } = requireFromApp("playwright");

// Fixed timestamp so dates, relative times, and Birch's pre-seeded live print
// (50 s into a 120 s job) render identically on every run.
const FIXED_NOW_MS = Date.parse("2026-12-24T15:00:00.000Z");

const DEMO_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

// Six scenes from the offline demo (no camera required).
// Headlines are 4 to 6 words.
const SCENES = [
  {
    id: "01-home",
    headline: "Your workshop in one view",
    nav: "Home",
  },
  {
    id: "02-live-print",
    headline: "Watch prints grow in real time",
    nav: "Printer monitor",
    then: async (page) => {
      const birch = page.locator(".live-mini:has-text('Birch')").first();
      if (await birch.count()) {
        await birch.click();
      } else {
        await page.locator(".live-mini").first().click();
      }
      await page.waitForTimeout(400);
    },
  },
  {
    id: "03-spools",
    headline: "Know what’s left on every spool",
    nav: "My filaments",
    sceneCss: `
      /* Keep the color view front-and-center on tablets instead of showing a reagent file path. */
      .page-body > .detail,
      .page-body > .shelf-resize { display: none !important; }
      .page-body > .list.wide { width: 100% !important; max-width: 100% !important; flex: 1 1 auto !important; }
    `,
    then: async (page) => {
      // Switch to Color view whether on desktop segmented tabs or compact Filters sheet.
      const colorTab = page.locator(".seg button", { hasText: "Color" }).first();
      if (await colorTab.isVisible().catch(() => false)) {
        await colorTab.click();
        await page.waitForTimeout(250);
        return;
      }
      const filtersBtn = page.locator(".mf-filter-btn").first();
      if (await filtersBtn.isVisible().catch(() => false)) {
        await filtersBtn.click();
        await page.waitForSelector(".mf-filters-sheet", { timeout: 4_000 }).catch(() => {});
        const sheetColor = page.locator(".mf-filters-sheet .seg button", { hasText: "Color" }).first();
        if (await sheetColor.isVisible().catch(() => false)) {
          await sheetColor.click();
          await page.waitForTimeout(200);
        }
        const doneBtn = page.locator(".mf-filters-sheet button", { hasText: "Done" }).first();
        if (await doneBtn.isVisible().catch(() => false)) {
          await doneBtn.click();
          await page.waitForTimeout(200);
        }
      }
    },
  },
  {
    id: "04-vault",
    headline: "Browse your 3D model Vault",
    nav: "Vault",
    sceneCss: `
      /* Fit all four demo models cleanly on phone and narrow widths. */
      @media (max-width: 599px) {
        .vault-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 10px !important;
        }
        .vault-card { padding: 8px !important; }
        .vault-thumb { aspect-ratio: 4 / 3 !important; }
        .vault-title { font-size: 13px !important; line-height: 1.25 !important; }
        .vault-meta, .vault-card .chips { font-size: 11px !important; }
      }
    `,
  },
  {
    id: "05-media",
    headline: "Print photos and timelapses",
    nav: "Media",
  },
  {
    id: "06-print-log",
    headline: "Keep a log of every print",
    nav: "Lore",
    then: async (page) => {
      const tab = page.locator(".lore-tabs button", { hasText: "Print log" }).first();
      if (await tab.isVisible().catch(() => false)) {
        await tab.click();
        await page.waitForTimeout(200);
      }
    },
  },
];

// Screenshot targets rendered at real device pixel scale (never upscaled).
// Apple Screenshot Specifications checked against App Store Connect (Oct 2026):
// - iPhone 6.3" Dynamic Island (1206x2622) is the required iPhone slot.
// - iPhone 6.9" Dynamic Island (1320x2868) is accepted as the large iPhone slot.
// - iPad 13" (2064x2752) is required when supporting iPad (TARGETED_DEVICE_FAMILY 1,2).
// - iPhone Duo outer (1398x2034) and inner (2007x2853) are accepted now and required Apr 2027.
// Google Play Graphic Asset Specifications:
// - PNG without alpha, max aspect ratio 2.3:1.
// - Phone 1080x1920 rendered at 411 px CSS width @ 2.627x scale so nav labels never truncate.
// - 7" tablet 1260x2240, 10" tablet 1620x2880 (both 9:16),
//   foldable outer 1080x1728 (10:16) and inner 1:1 (1920x1920) & 4:3 (1920x1440).
const TARGETS = [
  // Apple App Store
  { store: "apple", name: "iphone-6.3", width: 1206, height: 2622, scale: 3, isMobile: true, maxAspect: 3.0 },
  { store: "apple", name: "iphone-6.9", width: 1320, height: 2868, scale: 3, isMobile: true, maxAspect: 3.0 },
  { store: "apple", name: "ipad-13", width: 2064, height: 2752, scale: 2, isMobile: false, maxAspect: 3.0 },
  { store: "apple", name: "iphone-duo-outer", width: 1398, height: 2034, scale: 3, isMobile: true, maxAspect: 3.0 },
  { store: "apple", name: "iphone-duo-inner", width: 2007, height: 2853, scale: 3, isMobile: false, maxAspect: 3.0 },

  // Google Play
  { store: "google", name: "phone", width: 1080, height: 1920, scale: 2.627, appCssW: 411, isMobile: true, maxAspect: 2.3 },
  { store: "google", name: "tablet-7", width: 1260, height: 2240, scale: 2, isMobile: false, maxAspect: 2.3 },
  { store: "google", name: "tablet-10", width: 1620, height: 2880, scale: 2, isMobile: false, maxAspect: 2.3 },
  { store: "google", name: "foldable-outer", width: 1080, height: 1728, scale: 2.627, appCssW: 411, isMobile: true, maxAspect: 2.3 },
  { store: "google", name: "foldable-inner-square", width: 1920, height: 1920, scale: 2, isMobile: false, maxAspect: 2.3 },
  { store: "google", name: "foldable-inner-4x3", width: 1920, height: 1440, scale: 2, isMobile: false, maxAspect: 2.3 },
];

/** Computes frame layout geometry in exact device pixels so the app screenshot is never upscaled. */
function computeFrameLayout(target) {
  const { width: W, height: H, scale } = target;
  const roundScale = (px) => Math.max(scale, Math.floor(px / scale) * scale);
  if (target.appCssW) {
    // Explicit CSS viewport width (e.g. 411 px @ 2.627x -> ~1080 px crisp width).
    const bannerPx = Math.round(H * 0.125);
    const padBottom = 0;
    const appPxW = Math.min(W, Math.round(target.appCssW * scale));
    const appPxH = H - bannerPx - padBottom;
    return {
      W,
      H,
      scale,
      bannerPx,
      padX: Math.max(0, Math.floor((W - appPxW) / 2)),
      appPxW,
      appPxH,
      appCssW: target.appCssW,
      appCssH: Math.floor(appPxH / scale),
    };
  }
  const bannerPx = roundScale(H * (H >= W ? 0.13 : 0.16));
  const padX = roundScale(W * 0.045);
  const padBottom = roundScale(H * 0.03);
  const appPxW = roundScale(W - padX * 2);
  const appPxH = roundScale(H - bannerPx - padBottom);
  return {
    W,
    H,
    scale,
    bannerPx,
    padX: Math.floor((W - appPxW) / 2),
    appPxW,
    appPxH,
    appCssW: appPxW / scale,
    appCssH: appPxH / scale,
  };
}

/** Serves app/dist-demo statically on localhost with an ephemeral port. */
async function startStaticServer(rootDir) {
  const root = resolve(rootDir);
  const srv = createHttpServer((req, res) => {
    const rawPath = (req.url || "/").split("?")[0];
    const target = resolve(root, "." + (rawPath === "/" ? "/index.html" : rawPath));
    if (!target.startsWith(root)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      res.writeHead(404).end("Not found");
      return;
    }
    try {
      const body = readFileSync(target);
      const mime = DEMO_MIME[extname(target).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime });
      res.end(body);
    } catch {
      res.writeHead(404).end("Not found");
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const addr = srv.address();
  return { srv, url: `http://127.0.0.1:${addr.port}/`, origin: `http://127.0.0.1:${addr.port}` };
}

/** Opens a page from the phone tab bar or the sidebar navigation menu. */
async function openPage(page, label) {
  const tab = page.locator(".tab-bar button", { hasText: label });
  if ((await tab.count()) && (await tab.first().isVisible())) {
    await tab.first().click();
    return true;
  }
  const more = page.locator(".tab-bar button", { hasText: "More" });
  if ((await more.count()) && (await more.first().isVisible())) {
    await more.first().click();
  }
  const item = page.locator(".sidebar .nav-btn", { hasText: label }).first();
  if (!(await item.isVisible().catch(() => false))) {
    for (const sec of await page.locator(".nav-section[aria-expanded=false]").all()) {
      await sec.click();
    }
  }
  if (!(await item.count())) {
    return false;
  }
  await item.click();
  return true;
}

// ---------------------------------------------------------------------------
// Minimal pure-Node PNG codec & validator:
// - Converts RGBA (color type 6) or RGB (color type 2) PNGs into strict 24-bit
//   opaque RGB PNGs (color type 2, bit depth 8, no alpha, no tRNS).
// - Verifies exact width, height, color type, non-blank pixel variance, and size.
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let hasTrns = false;
  const idatParts = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "tRNS") {
      hasTrns = true;
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatParts));
  const pixels = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[rowStart + x];
      const a = x >= bpp ? pixels[outStart + x - bpp] : 0;
      const b = y > 0 ? pixels[outStart - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[outStart - stride + x - bpp] : 0;
      let val = cur;
      if (filter === 1) val = (cur + a) & 0xff;
      else if (filter === 2) val = (cur + b) & 0xff;
      else if (filter === 3) val = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (cur + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG filter: ${filter}`);
      pixels[outStart + x] = val;
    }
  }
  return { width, height, bitDepth, colorType, hasTrns, pixels };
}

/** Converts any 8-bit RGB or RGBA PNG buffer into an opaque 24-bit RGB PNG (color type 2). */
function toOpaqueRgbPng(pngBuf, bgRgb = [21, 20, 18]) {
  const { width, height, colorType, hasTrns, pixels } = decodePng(pngBuf);
  if (colorType === 2 && !hasTrns) return pngBuf;

  const rgbStride = width * 3;
  const raw = Buffer.alloc(height * (rgbStride + 1));
  const [br, bg, bb] = bgRgb;
  for (let y = 0; y < height; y++) {
    const rowOut = y * (rgbStride + 1);
    raw[rowOut] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * (colorType === 6 ? 4 : 3);
      const di = rowOut + 1 + x * 3;
      if (colorType === 6) {
        const a = pixels[si + 3];
        if (a === 255) {
          raw[di] = pixels[si];
          raw[di + 1] = pixels[si + 1];
          raw[di + 2] = pixels[si + 2];
        } else {
          const inv = 255 - a;
          raw[di] = Math.round((pixels[si] * a + br * inv) / 255);
          raw[di + 1] = Math.round((pixels[si + 1] * a + bg * inv) / 255);
          raw[di + 2] = Math.round((pixels[si + 2] * a + bb * inv) / 255);
        }
      } else {
        raw[di] = pixels[si];
        raw[di + 1] = pixels[si + 1];
        raw[di + 2] = pixels[si + 2];
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB (no alpha)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(raw, { level: 6 })),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Verifies output PNG dimensions, opaque RGB format, aspect ratio, file size, and non-blank content. */
function verifyPngFile(filePath, expectedW, expectedH, opts = {}) {
  const buf = readFileSync(filePath);
  if (opts.maxBytes && buf.length > opts.maxBytes) {
    throw new Error(`${filePath}: size ${buf.length} exceeds ${opts.maxBytes} bytes`);
  }
  const { width, height, colorType, hasTrns, pixels } = decodePng(buf);
  if (width !== expectedW || height !== expectedH) {
    throw new Error(`${filePath}: expected ${expectedW}x${expectedH}, got ${width}x${height}`);
  }
  if (colorType !== 2 || hasTrns) {
    throw new Error(`${filePath}: must be opaque 24-bit RGB PNG (colorType=${colorType}, hasTrns=${hasTrns})`);
  }
  if (opts.maxAspect) {
    const ratio = Math.max(width, height) / Math.min(width, height);
    if (ratio > opts.maxAspect) {
      throw new Error(`${filePath}: aspect ratio ${ratio.toFixed(2)} exceeds ${opts.maxAspect}`);
    }
  }
  // Sample luma variance across the image to ensure it is not blank or solid.
  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 3;
      const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      sum += luma;
      sumSq += luma * luma;
      count++;
    }
  }
  const mean = sum / count;
  const stddev = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  if (stddev < 8) {
    throw new Error(`${filePath}: image looks blank or flat (luma stddev=${stddev.toFixed(2)})`);
  }
}

/** Composites the real app screenshot beneath a clean 4-6 word headline at exact W x H pixels. */
async function compositeFramedShot(browser, appPngBuf, layout, headline) {
  const ctx = await browser.newContext({
    viewport: { width: layout.W, height: layout.H },
    deviceScaleFactor: 1,
  });
  try {
    const page = await ctx.newPage();
    const imgSrc = `data:image/png;base64,${appPngBuf.toString("base64")}`;
    const fontSize = Math.round(Math.min(layout.bannerPx * 0.34, layout.W * 0.056));
    const radius = layout.padX > 0 ? Math.round(Math.min(layout.W, layout.H) * 0.024) : 0;
    const esc = headline.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${layout.W}px;
    height: ${layout.H}px;
    overflow: hidden;
    background: linear-gradient(180deg, #1b1815 0%, #141210 100%);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #f6f2ea;
  }
  .banner {
    height: ${layout.bannerPx}px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 ${Math.max(layout.padX, 32)}px;
    text-align: center;
  }
  .headline {
    font-size: ${fontSize}px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.15;
    color: #f6f2ea;
  }
  .stage {
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }
  .frame {
    width: ${layout.appPxW}px;
    height: ${layout.appPxH}px;
    border-radius: ${radius}px;
    overflow: hidden;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55), 0 0 0 2px rgba(255, 255, 255, 0.08);
    background: #141210;
  }
  .frame img {
    display: block;
    width: ${layout.appPxW}px;
    height: ${layout.appPxH}px;
    object-fit: cover;
    object-position: top center;
  }
</style>
</head>
<body>
  <div class="banner"><div class="headline">${esc}</div></div>
  <div class="stage">
    <div class="frame"><img src="${imgSrc}" alt=""></div>
  </div>
</body>
</html>`);
    await page.waitForLoadState("load");
    const rawPng = await page.screenshot({ type: "png", omitBackground: false });
    return toOpaqueRgbPng(rawPng);
  } finally {
    await ctx.close();
  }
}

/** Generates the 1024x500 Google Play feature graphic using the app's own icon. */
async function buildGoogleFeatureGraphic(browser, outPath) {
  const iconB64 = readFileSync(androidIconSrc).toString("base64");
  const ctx = await browser.newContext({
    viewport: { width: 1024, height: 500 },
    deviceScaleFactor: 1,
  });
  try {
    const page = await ctx.newPage();
    await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1024px;
    height: 500px;
    overflow: hidden;
    background: radial-gradient(circle at 22% 50%, #2c2620 0%, #171411 65%, #110f0d 100%);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #f6f2ea;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 56px;
    padding: 0 72px;
  }
  .icon {
    width: 224px;
    height: 224px;
    border-radius: 48px;
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.55);
    flex: none;
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .title {
    font-size: 74px;
    font-weight: 800;
    letter-spacing: -0.03em;
    line-height: 1.02;
    color: #f6f2ea;
  }
  .sub {
    font-size: 28px;
    font-weight: 500;
    line-height: 1.3;
    color: #cfc6b8;
    max-width: 560px;
  }
</style>
</head>
<body>
  <img class="icon" src="data:image/png;base64,${iconB64}" alt="">
  <div class="copy">
    <div class="title">SpoolBook</div>
    <div class="sub">Printers, spools, and 3D models in your pocket.</div>
  </div>
</body>
</html>`);
    await page.waitForLoadState("load");
    const rawPng = await page.screenshot({ type: "png", omitBackground: false });
    const rgbPng = toOpaqueRgbPng(rawPng);
    writeFileSync(outPath, rgbPng);
    verifyPngFile(outPath, 1024, 500);
  } finally {
    await ctx.close();
  }
}

/** Copies and normalizes the 512x512 full-square Google Play app icon (opaque RGB, < 1 MB). */
function buildGoogleAppIcon(outPath) {
  if (!existsSync(androidIconSrc)) {
    throw new Error(`Missing source Android icon at ${androidIconSrc}`);
  }
  const rgbPng = toOpaqueRgbPng(readFileSync(androidIconSrc));
  writeFileSync(outPath, rgbPng);
  verifyPngFile(outPath, 512, 512, { maxBytes: 1_000_000 });
}

async function main() {
  if (!existsSync(join(distDemoDir, "index.html"))) {
    throw new Error("app/dist-demo is not built. Run: npm --prefix app run build:demo");
  }
  // Start empty, so a scene that was renamed or removed leaves no old picture behind.
  for (const store of ["apple", "google"]) rmSync(join(outDir, store), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const { srv, url, origin } = await startStaticServer(distDemoDir);
  const browser = await chromium.launch();
  const errors = [];
  let generatedCount = 0;

  try {
    for (const target of TARGETS) {
      const layout = computeFrameLayout(target);
      const targetDir = join(outDir, target.store, target.name);
      mkdirSync(targetDir, { recursive: true });

      const context = await browser.newContext({
        viewport: { width: layout.appCssW, height: layout.appCssH },
        deviceScaleFactor: layout.scale,
        hasTouch: true,
        isMobile: target.isMobile,
        timezoneId: "UTC",
        locale: "en-US",
      });

      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      let currentScene = "init";

      page.on("pageerror", (e) => errors.push(`${target.store}/${target.name}/${currentScene}: pageerror: ${e.message}`));
      page.on("response", (res) => {
        if (res.status() === 404) {
          errors.push(`${target.store}/${target.name}/${currentScene}: 404 ${res.url()}`);
        }
      });
      page.on("request", (req) => {
        const u = req.url();
        if (u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("about:")) return;
        if (!u.startsWith(origin)) {
          errors.push(`${target.store}/${target.name}/${currentScene}: request left demo origin: ${u}`);
        }
      });

      // Freeze Date deterministically and default My Filaments to Color view before app scripts load.
      await page.addInitScript((fixedMs) => {
        const RealDate = Date;
        class FixedDate extends RealDate {
          constructor(...args) {
            if (args.length === 0) super(fixedMs);
            else super(...args);
          }
          static now() {
            return fixedMs;
          }
        }
        FixedDate.UTC = RealDate.UTC;
        FixedDate.parse = RealDate.parse;
        globalThis.Date = FixedDate;
        try {
          globalThis.localStorage.setItem("spoolbook.myFilaments.view", "color");
        } catch {
          /* ignore */
        }
      }, FIXED_NOW_MS);

      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForSelector(".main", { timeout: 20_000 });
      // Hide the demo banner AND collapse its reserved top space via script-injected CSS only (never in app code).
      await page.addStyleTag({
        content: `
          .demo-bar { display: none !important; }
          html.in-demo { --demo-bar-total: 0px !important; }
          html.in-demo .app { padding-top: 0 !important; }
          html.in-demo.dock .sidebar,
          html.in-demo .zoom-view,
          html.in-demo .wall-kiosk,
          html.in-demo .overlay,
          html.in-demo .scan-full,
          html.in-demo .printer-picker { top: 0 !important; }
        `,
      });
      await page.evaluate(() => {
        document.documentElement.style.setProperty("--demo-bar-total", "0px");
        document.documentElement.classList.remove("in-demo");
      });
      await page.waitForTimeout(400);

      for (const scene of SCENES) {
        currentScene = scene.id;
        let sceneStyleEl = null;
        if (scene.sceneCss) {
          sceneStyleEl = await page.addStyleTag({ content: scene.sceneCss });
        }
        const ok = await openPage(page, scene.nav);
        if (!ok) {
          errors.push(`${target.store}/${target.name}/${scene.id}: could not open nav "${scene.nav}"`);
          if (sceneStyleEl) await sceneStyleEl.evaluate((el) => el.remove());
          continue;
        }
        if (scene.then) {
          await scene.then(page);
        }
        await page.waitForTimeout(450);

        const appPng = await page.screenshot({ type: "png", omitBackground: false });
        const framedPng = await compositeFramedShot(browser, appPng, layout, scene.headline);
        const outPath = join(targetDir, `${scene.id}.png`);
        writeFileSync(outPath, framedPng);
        verifyPngFile(outPath, target.width, target.height, { maxAspect: target.maxAspect });
        generatedCount++;

        if (sceneStyleEl) await sceneStyleEl.evaluate((el) => el.remove());
      }

      await context.close();
      console.log(`Generated ${SCENES.length} shots for ${target.store}/${target.name} (${target.width}x${target.height} @${target.scale}x)`);
    }

    // Google Play feature graphic and app icon.
    const googleDir = join(outDir, "google");
    mkdirSync(googleDir, { recursive: true });
    const featurePath = join(googleDir, "feature-graphic-1024x500.png");
    await buildGoogleFeatureGraphic(browser, featurePath);
    generatedCount++;
    console.log("Generated google/feature-graphic-1024x500.png");

    const iconPath = join(googleDir, "icon-512x512.png");
    buildGoogleAppIcon(iconPath);
    generatedCount++;
    console.log("Generated google/icon-512x512.png");
  } finally {
    await browser.close();
    await new Promise((r) => srv.close(r));
  }

  if (errors.length) {
    console.error(`Store pictures failed (${errors.length} error(s)):\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`All ${generatedCount} store picture files generated and verified in ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
