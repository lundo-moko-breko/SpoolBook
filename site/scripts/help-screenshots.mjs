#!/usr/bin/env node
/**
 * Captures Help guide screenshots from the built demo app (`app/dist-demo`)
 * using Playwright.
 *
 * Only screenshots referenced in `docs/guide/*.md` are captured by default
 * (pass `--all` to capture every entry in `HELP_SCREENSHOTS`).
 *
 * Run outside the sandbox where headless Chromium is allowed:
 *   cd app && npm run build:demo
 *   cd ../site && node scripts/help-screenshots.mjs
 *
 * Output:
 *   app/public/help/screens/<name>-light.webp (and -dark.webp)
 *   site/public/help/screens/<name>-light.webp (and -dark.webp)
 */

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const DEMO_DIR = join(ROOT, "app", "dist-demo");
const GUIDE_DIR = join(ROOT, "docs", "guide");
const APP_OUT = join(ROOT, "app", "public", "help", "screens");
const SITE_OUT = join(ROOT, "site", "public", "help", "screens");

const MAX_APP_BYTES = 600 * 1024;

// Only pages that show something in the demo (it has no Print setup).
// Exact sidebar labels from `app/src/nav.ts` (and bottom Settings links).
export const HELP_SCREENSHOTS = [
  { name: "help-filaments", navLabel: "My filaments", width: 1100, height: 700, alt: "My filaments screen showing filament rows, color swatches, and spool counts" },
  { name: "help-monitor", navLabel: "Printer monitor", width: 1100, height: 700, alt: "Printer monitor screen showing three printers, one of them printing" },
  { name: "help-vault", navLabel: "Vault", width: 1100, height: 700, alt: "Vault screen showing models as pictures, with folders and tags" },
  { name: "help-places", navLabel: "Locations", open: "Tree", width: 1100, height: 700, alt: "Locations screen in Tree view: a workshop room with a dry box, printers, and a shelf rack, and the spools in each" },
  { name: "help-labels", navLabel: "Labels", open: "Workshop spool stickers", width: 1100, height: 700, alt: "Labels screen with a sheet of spool stickers open, its print settings, and a round QR label" },
];

function referencedScreenshotNames() {
  if (!existsSync(GUIDE_DIR)) return new Set();
  const refs = new Set();
  for (const file of readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"))) {
    const raw = readFileSync(join(GUIDE_DIR, file), "utf8");
    for (const m of raw.matchAll(/\/help\/screens\/([a-z0-9-]+?)(?:-(?:light|dark))?\.webp/gi)) {
      refs.add(m[1].toLowerCase());
    }
  }
  return refs;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".json": "application/json",
};

function startStaticServer(dir) {
  return new Promise((resolveServer) => {
    const server = http.createServer(async (req, res) => {
      const clean = (req.url || "/").split("?")[0];
      const rel = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
      const file = join(dir, rel);
      try {
        const buf = await readFile(file);
        res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
        res.end(buf);
      } catch {
        res.writeHead(404);
        res.end("Not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  const captureAll = process.argv.includes("--all");
  const referenced = referencedScreenshotNames();
  const targets = captureAll
    ? HELP_SCREENSHOTS
    : HELP_SCREENSHOTS.filter((s) => referenced.has(s.name.toLowerCase()));

  if (targets.length === 0) {
    console.log("No help screenshots are referenced in docs/guide/*.md (pass --all to capture all).");
    return;
  }

  if (!existsSync(join(DEMO_DIR, "index.html"))) {
    console.error("Missing app/dist-demo/index.html. Run `cd app && npm run build:demo` first.");
    process.exit(1);
  }
  const { chromium } = await import("playwright");
  const sharp = (await import("sharp")).default;

  mkdirSync(APP_OUT, { recursive: true });
  mkdirSync(SITE_OUT, { recursive: true });

  const { server, url } = await startStaticServer(DEMO_DIR);
  const browser = await chromium.launch();
  let totalBytes = 0;

  try {
    for (const mode of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 1100, height: 700 },
        colorScheme: mode,
        deviceScaleFactor: 1.25,
      });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(500);

      for (const shot of targets) {
        const navBtn = page.locator("nav button, aside button").filter({ hasText: shot.navLabel }).first();
        if ((await navBtn.count()) === 0) {
          throw new Error(`Sidebar label not found in demo app: "${shot.navLabel}" (for ${shot.name})`);
        }
        await navBtn.click();
        await page.waitForTimeout(400);
        // What to open on the page, so the picture shows more than a list.
        if (shot.open) {
          await page.locator(".main button, main button").filter({ hasText: shot.open }).first().click();
          await page.waitForTimeout(400);
        }
        // Leave out the demo's own bar at the top.
        const top = Math.round((await page.locator(".sidebar").first().boundingBox())?.y ?? 0);
        const png = await page.screenshot({ type: "png", clip: { x: 0, y: top, width: 1100, height: 700 - top } });
        const webp = await sharp(png).webp({ quality: 75 }).toBuffer();
        totalBytes += webp.length;
        const filename = `${shot.name}-${mode}.webp`;
        await writeFile(join(APP_OUT, filename), webp);
        await writeFile(join(SITE_OUT, filename), webp);
        console.log(`Captured ${filename} (${(webp.length / 1024).toFixed(1)} KB)`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`Total app screenshot size: ${(totalBytes / 1024).toFixed(1)} KB (limit ${(MAX_APP_BYTES / 1024).toFixed(0)} KB)`);
  if (totalBytes > MAX_APP_BYTES) {
    console.error(`Help screenshots exceed the 600 KB app budget (${totalBytes} bytes). Lower quality or reduce shots.`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
