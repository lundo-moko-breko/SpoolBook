#!/usr/bin/env node
/**
 * Playwright layout check for spoolbook.net:
 * - Zero sideways scrolling at 373, 393, 744, and 1440 px in dark and light themes
 * - Big GitHub button visible without scrolling on Home at 1440x900 and 393x852
 * - Zero network requests to external hosts when any page loads
 * - Optional screenshot output dir: node tests/layout.mjs ../scratch/website
 */
import http from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = resolve(here, "..");
const distDir = join(siteDir, "dist");
const shotDir = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
};

function startStaticServer() {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const candidates = [
        join(distDir, reqPath),
        join(distDir, reqPath, "index.html"),
        join(distDir, `${reqPath}.html`),
      ];
      let file = candidates.find((p) => existsSync(p) && statSync(p).isFile());
      let status = 200;
      if (!file) {
        file = join(distDir, "404", "index.html");
        if (!existsSync(file)) file = join(distDir, "404.html");
        status = 404;
      }
      res.statusCode = status;
      res.setHeader("Content-Type", MIME[extname(file)] || "application/octet-stream");
      res.end(readFileSync(file));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const WIDTHS = [
  { name: "373", width: 373, height: 644 },
  { name: "393", width: 393, height: 852 },
  { name: "744", width: 744, height: 1024 },
  { name: "1440", width: 1440, height: 900 },
];

const PAGES = [
  { name: "home", path: "/" },
  { name: "features", path: "/features" },
  { name: "transmogrify", path: "/transmogrify" },
  { name: "enchantments", path: "/enchantments" },
  { name: "download", path: "/download" },
  { name: "help", path: "/help" },
  { name: "help-start", path: "/help/getting-started" },
  { name: "not-found", path: "/404" },
];

const { server, origin } = await startStaticServer();
const browser = await chromium.launch();
const problems = [];

try {
  for (const theme of ["dark", "light"]) {
    for (const vp of WIDTHS) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
      });
      const page = await ctx.newPage();
      const foreign = [];
      page.on("request", (req) => {
        const u = req.url();
        if (u.startsWith("http://") || u.startsWith("https://")) {
          if (!u.startsWith(origin)) foreign.push(u);
        }
      });

      for (const pg of PAGES) {
        await page.goto(`${origin}${pg.path}`, { waitUntil: "networkidle" });
        const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
        if (scrollW > vp.width + 1) {
          problems.push(`${theme}/${vp.name}/${pg.name}: horizontal overflow (${scrollW} > ${vp.width})`);
        }
        if (pg.name === "home" && (vp.width === 1440 || vp.width === 393)) {
          const box = await page.locator(".hero .btn-github").boundingBox();
          if (!box || box.y + box.height > vp.height) {
            problems.push(`${theme}/${vp.name}/home: GitHub CTA not fully visible above the fold`);
          }
        }
        if (shotDir && (vp.width === 1440 || vp.width === 393) && ["home", "features", "transmogrify", "enchantments", "download"].includes(pg.name)) {
          const kind = vp.width === 1440 ? "desktop" : "phone";
          // Scroll through once so pictures further down have loaded.
          await page.evaluate(async () => {
            for (let y = 0; y < document.body.scrollHeight; y += 600) {
              window.scrollTo(0, y);
              await new Promise((r) => setTimeout(r, 60));
            }
            window.scrollTo(0, 0);
            await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
          });
          await page.screenshot({
            path: join(shotDir, `${pg.name}-${kind}-${theme}.png`),
            fullPage: true,
          });
        }
      }

      if (foreign.length) {
        problems.push(`${theme}/${vp.name}: external requests detected: ${foreign.join(", ")}`);
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

if (problems.length) {
  console.error("Site layout check failed:\n" + problems.map((p) => `  ${p}`).join("\n"));
  process.exit(1);
}
console.log(`Site layout check passed (${PAGES.length} pages x ${WIDTHS.length} widths x 2 themes).`);
