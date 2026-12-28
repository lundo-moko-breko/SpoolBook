#!/usr/bin/env node
/**
 * Captures current SpoolBook app screenshots from the sample demo library
 * into site/src/assets/screens/ at 2x scale in dark and light themes.
 *
 * Run manually from site/:  npm run screenshots
 * Only some of them:        npm run screenshots -- transmogrify enchantment-lab
 */
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = resolve(here, "..");
const repoDir = resolve(siteDir, "..");
const appDir = join(repoDir, "app");
const demoDir = join(here, "demo-library");
const outDir = join(siteDir, "src", "assets", "screens");

mkdirSync(outDir, { recursive: true });

// Load Vite from app/node_modules so site/ does not need a duplicate Vite install.
const appRequire = createRequire(join(appDir, "package.json"));
const { createServer } = appRequire("vite");

// Crisp made-up SVG covers for Vault demo cards so screenshots never show generic placeholder boxes.
const VAULT_COVERS = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#221b35"/><stop offset="100%" stop-color="#14101f"/></linearGradient></defs><rect width="320" height="220" fill="url(#bg)"/><g transform="translate(160 118)"><polygon points="-76,-28 0,-64 76,-28 0,8" fill="#18b5d8"/><polygon points="-76,-28 0,8 0,68 -76,32" fill="#1183a0"/><polygon points="76,-28 0,8 0,68 76,32" fill="#0d657c"/><polygon points="-58,-18 0,-46 58,-18 0,10" fill="#232036" opacity="0.55"/><polygon points="-44,18 -4,38 -4,56 -44,36" fill="#f4f4f1" opacity="0.88"/></g></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#261c34"/><stop offset="100%" stop-color="#14101f"/></linearGradient></defs><rect width="320" height="220" fill="url(#bg)"/><g transform="translate(160 116)"><path d="M-84 30 C-72 -24,-22 -58,28 -44 C56 -36,78 -12,86 14 C64 2,42 10,24 26 C0 48,-46 52,-84 30 Z" fill="#9c83f0"/><path d="M-46 10 C-26 -24,18 -36,54 -14 C32 -16,12 -4,-6 14 C-20 28,-36 26,-46 10 Z" fill="#c7b7ff" opacity="0.6"/><circle cx="48" cy="-16" r="5" fill="#ffd600"/><polygon points="-64,34 -34,18 -14,42 -48,50" fill="#7058c8"/></g></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e2433"/><stop offset="100%" stop-color="#13111d"/></linearGradient></defs><rect width="320" height="220" fill="url(#bg)"/><g transform="translate(160 116)"><polygon points="-82,-12 0,-52 82,-12 0,28" fill="#ee7d2b"/><polygon points="-82,-12 0,28 0,52 -82,12" fill="#c75e16"/><polygon points="82,-12 0,28 0,52 82,12" fill="#9a440d"/><polygon points="-50,-12 0,-36 50,-12 0,12" fill="#f7b35b" opacity="0.55"/></g></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1c272c"/><stop offset="100%" stop-color="#14101f"/></linearGradient></defs><rect width="320" height="220" fill="url(#bg)"/><g transform="translate(160 114)"><circle cx="0" cy="0" r="58" fill="#2ea853" opacity="0.92"/><circle cx="0" cy="0" r="34" fill="#14101f"/><circle cx="0" cy="0" r="16" fill="#8fd46b"/><rect x="-74" y="-8" width="148" height="16" rx="8" fill="#8fd46b" opacity="0.3"/></g></svg>`,
];

function svgDataUri(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Goes to a page from the tab bar, or from the menu (opening it on a phone). */
async function openNav(page, label) {
  const tab = page.locator(".tab-bar button", { hasText: label }).locator("visible=true");
  if (await tab.count()) return tab.first().click();
  const more = page.locator(".tab-bar button", { hasText: "More" }).locator("visible=true");
  if (await more.count()) await more.first().click();
  const item = page.locator(".sidebar .nav-btn", { hasText: label }).first();
  if (!(await item.isVisible())) {
    for (const s of await page.locator(".nav-section[aria-expanded=false]").all()) await s.click();
  }
  await item.click();
}

/** The sample camera alert would be the loudest thing on the monitor, so answer it first. */
async function dismissAlert(page) {
  const ok = page.locator("button", { hasText: "Not a problem" }).locator("visible=true");
  if (await ok.count()) await ok.first().click();
}

async function polishPage(page) {
  const covers = VAULT_COVERS.map(svgDataUri);
  // The preview's camera is a gray card with a caption: show the printer's picture instead.
  await page.evaluate(() => {
    for (const img of document.querySelectorAll("img")) {
      const b64 = img.src.split("data:image/svg+xml;base64,")[1];
      if (!b64 || !atob(b64).includes("camera (preview)")) continue;
      img.src = "/printers/anycubic-kobra-s1-max.webp";
      img.style.objectFit = "contain";
      img.style.background = "radial-gradient(circle at 50% 60%, #4a4458, #1d1829)";
    }
  });
  await page.evaluate((coverUris) => {
    // The phone's Home shows the library's name, which is "Preview" in this mode.
    for (const h of document.querySelectorAll("body *")) {
      if (!h.children.length && h.textContent.trim() === "Preview") h.textContent = "Home workshop";
    }
    // Hide the browser preview banner and any error notices from sample data.
    let style = document.getElementById("sb-shot-polish");
    if (!style) {
      style = document.createElement("style");
      style.id = "sb-shot-polish";
      style.textContent = `
        .lib-none { display: none !important; }
        .notice.error { display: none !important; }
        .update-btn { display: none !important; }
        img.vault-thumb { object-fit: cover !important; }
      `;
      document.head.appendChild(style);
    }
    // Replace generic Vault placeholder covers with crisp sample 3D model artwork.
    const thumbs = document.querySelectorAll("img.vault-thumb, img.vault-hero");
    thumbs.forEach((img, idx) => {
      const src = img.getAttribute("src") || "";
      if (!src || src.includes("svg+xml") || src.includes("placeholder") || img.naturalWidth === 0) {
        img.setAttribute("src", coverUris[idx % coverUris.length]);
      }
    });
  }, covers);
}

async function cleanupOverlays(page) {
  const closeViewer = page.locator(".model-viewer-head button", { hasText: "Close" });
  if (await closeViewer.count()) {
    await closeViewer.first().click().catch(() => {});
    await page.waitForTimeout(150);
  }
  const x = page.locator(".overlay .modal-x");
  for (let i = 0; i < 3 && (await x.count()); i++) {
    await x.last().click().catch(() => {});
    await page.waitForTimeout(100);
  }
  if (await page.locator(".lore-sidebar").isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
  }
}

/** Only the part of the page from the top of one element to the bottom of another, with a little room. */
async function around(first, last, room = 8) {
  await first.evaluate((el) => {
    el.style.scrollMarginTop = "90px";
    el.scrollIntoView({ block: "start" });
  });
  const a = await first.boundingBox();
  const b = await last.boundingBox();
  return { x: a.x - room, y: a.y - room, width: a.width + room * 2, height: b.y + b.height - a.y + room * 2 };
}

const DESKTOP_SHOTS = [
  {
    name: "filaments",
    run: async (p) => {
      await openNav(p, "My filaments");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "filament-spools",
    run: async (p) => {
      await openNav(p, "My filaments");
      await p.waitForTimeout(400);
      await p.locator("text=Silk PLA+").first().click();
      await p.waitForTimeout(500);
    },
  },
  {
    name: "monitor",
    run: async (p) => {
      await openNav(p, "Printer monitor");
      await p.waitForTimeout(400);
      const mini = p.locator(".live-mini").first();
      await mini.click();
      await p.waitForTimeout(600);
      await dismissAlert(p);
      await p.waitForTimeout(300);
    },
  },
  {
    name: "printers",
    size: { width: 1040, height: 780 },
    run: async (p) => {
      await openNav(p, "My printers");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "vault",
    size: { width: 1040, height: 780 },
    run: async (p) => {
      await openNav(p, "Vault");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "media",
    size: { width: 1040, height: 780 },
    run: async (p) => {
      await openNav(p, "Media");
      await p.waitForTimeout(500);
      // The sample pictures are plain shapes: show the made-up models instead.
      await p.evaluate((covers) => {
        document.querySelectorAll(".main img").forEach((img, i) => {
          img.src = covers[i % covers.length];
          img.style.objectFit = "cover";
        });
      }, VAULT_COVERS.map(svgDataUri));
      await p.waitForTimeout(200);
    },
  },
  {
    name: "vault-model-3d",
    run: async (p) => {
      await openNav(p, "Vault");
      await p.waitForTimeout(400);
      const card = p.locator(".vault-card:has-text('Swing Bin')").first();
      if (await card.count()) await card.click();
      await p.waitForTimeout(400);
      const btn3d = p.locator(".vault-table button:has-text('3D')").first();
      if (await btn3d.count()) {
        await btn3d.click();
        await p.waitForSelector(".model-viewer-foot", { timeout: 10000 }).catch(() => {});
      }
      await p.waitForTimeout(800);
    },
  },
  {
    name: "print-setup",
    run: async (p) => {
      await openNav(p, "Print setup");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "transmogrify",
    size: { width: 1360, height: 1000 },
    run: async (p) => {
      await openNav(p, "Print setup");
      await p.waitForTimeout(300);
      await p.getByRole("tab", { name: "Print", exact: true }).or(p.getByRole("button", { name: "Print", exact: true })).first().click();
      await p.waitForTimeout(500);
      await p.getByRole("button", { name: /^S1 Max/ }).first().click();
      await p.waitForTimeout(400);
      await p.getByRole("button", { name: "Existing project (.3mf)…" }).click();
      await p.locator(".print-transmog").waitFor();
      // White and red PLA go to the gray and blue PETG that's loaded, black stays black.
      const rows = p.locator(".transmog-map tbody select");
      for (const [i, slot] of ["slot 4", "slot 2", "slot 3"].entries()) {
        const label = await rows.nth(i).locator("option", { hasText: slot }).textContent();
        await rows.nth(i).selectOption({ label: label.trim() });
      }
    },
    clip: (p) => around(p.locator(".print-transmog"), p.locator(".print-transmog")),
  },
  {
    name: "enchantment-lab",
    size: { width: 1200, height: 1000 },
    run: async (p) => {
      await openNav(p, "Print setup");
      await p.waitForTimeout(300);
      await p.getByRole("tab", { name: "Enchantments" }).or(p.getByRole("button", { name: "Enchantments", exact: true })).first().click();
      await p.getByRole("button", { name: "+ New recipe" }).click();
      const lab = p.locator(".lab");
      await lab.locator("select").first().selectOption("PETG");
      for (const name of ["Easy support removal", "Good ironing", "Mouse ears"]) {
        await lab.getByRole("button", { name: `+ ${name}`, exact: true }).click();
      }
      await lab.locator(".lab-add summary").click();
      await lab.locator(".lab-sets summary").click();
    },
    clip: (p) => around(p.locator(".lab-step").first(), p.locator(".lab-sets")),
  },
  {
    name: "lore-print-log",
    run: async (p) => {
      await openNav(p, "Lore");
      await p.waitForTimeout(700);
    },
  },
  {
    name: "locations",
    run: async (p) => {
      await openNav(p, "Locations");
      await p.waitForTimeout(500);
    },
  },
];

const PHONE_SHOTS = [
  {
    name: "phone-home",
    run: async (p) => {
      await openNav(p, "Home");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "phone-monitor",
    run: async (p) => {
      await openNav(p, "Printer monitor");
      await p.waitForTimeout(500);
    },
  },
  {
    name: "phone-filaments",
    run: async (p) => {
      await openNav(p, "My filaments");
      await p.waitForTimeout(500);
    },
  },
];

const only = process.argv.slice(2);
const wanted = (shots) => (only.length ? shots.filter((s) => only.includes(s.name)) : shots);
const desktopShots = wanted(DESKTOP_SHOTS);
const phoneShots = wanted(PHONE_SHOTS);

process.env.SPOOLBOOK_PREVIEW_DIR = demoDir;
const server = await createServer({
  root: appDir,
  server: { port: 1425, strictPort: false },
  logLevel: "error",
});
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`Preview server running at ${url} with demo library ${demoDir}`);

const browser = await chromium.launch();
try {
  await Promise.all(["dark", "light"].map(async (theme) => {
    // Desktop 1440x900 @ 2x
    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
    });
    const dPage = await dCtx.newPage();
    await dPage.goto(url);
    await dPage.waitForSelector(".main", { timeout: 20000 });
    await dPage.waitForTimeout(700);
    for (const shot of desktopShots) {
      await cleanupOverlays(dPage);
      // A smaller window where a page would otherwise be mostly empty.
      await dPage.setViewportSize(shot.size ?? { width: 1440, height: 900 });
      await shot.run(dPage);
      await polishPage(dPage);
      await dPage.waitForTimeout(250);
      const outPath = join(outDir, `${shot.name}-${theme}.webp`);
      await sharp(await dPage.screenshot(shot.clip ? { clip: await shot.clip(dPage) } : {})).webp({ quality: 92 }).toFile(outPath);
      console.log(`  saved ${shot.name}-${theme}.webp`);
    }
    await dCtx.close();

    // Phone 393x852 @ 2x
    const pCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      colorScheme: theme,
    });
    const pPage = await pCtx.newPage();
    await pPage.goto(url);
    await pPage.waitForSelector(".main", { timeout: 20000 });
    await pPage.waitForTimeout(700);
    for (const shot of phoneShots) {
      await cleanupOverlays(pPage);
      await shot.run(pPage);
      await polishPage(pPage);
      await pPage.waitForTimeout(250);
      const outPath = join(outDir, `${shot.name}-${theme}.webp`);
      await sharp(await pPage.screenshot()).webp({ quality: 92 }).toFile(outPath);
      console.log(`  saved ${shot.name}-${theme}.webp`);
    }
    await pCtx.close();
  }));
} finally {
  await browser.close();
  await server.close();
}

console.log(`Done: captured ${(desktopShots.length + phoneShots.length) * 2} screenshots in ${outDir}`);
