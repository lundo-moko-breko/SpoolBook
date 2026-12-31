// Layout check: opens the main pages at phone and tablet sizes and fails when
// anything spills off the right edge of the screen. The smallest size is the
// iPhone Duo's outer screen (373 x 644), the size the phone layout is built for.
// It also opens every page in a small window on a computer and fails when the end of
// a page can't be scrolled to.
//
//   cd app && node tests/layout/check.mjs            # check only
//   cd app && node tests/layout/check.mjs shots/     # also save screenshots there
//
// Needs Playwright with Chromium (CI installs it; see .github/workflows/ci.yml).
import { createServer } from "vite";
import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

/** The screens the layout must fit. */
const SIZES = [
  { name: "duo-outer", width: 373, height: 644, hasTouch: true, isMobile: true },
  { name: "iphone", width: 393, height: 852, hasTouch: true, isMobile: true },
  { name: "iphone-land", width: 852, height: 393, hasTouch: true, isMobile: true },
  { name: "duo-inner", width: 669, height: 951, hasTouch: true, isMobile: true },
  { name: "ipad-mini", width: 744, height: 1133, hasTouch: true, isMobile: true },
  { name: "ipad-land", width: 1180, height: 820, hasTouch: true, isMobile: true },
];
const CONCURRENCY = 6;
/** My filaments keeps the view last used: pick one (on a phone the switch is in the Filters drawer). */
async function showMine(p, view) {
  const drawer = !(await p.locator(".mf-head .seg").count());
  if (drawer) await p.click(".mf-filter-btn");
  await p.click(`:is(.mf-head, .mf-side) .seg button:text-is('${view}')`);
}
/** The sample project with cyan, magenta, yellow and mixes. */
async function openTryColors(p) {
  await p.click("button:has-text('‹ Vault')");
  await p.click(".vault-card:has-text('Swing Bin')");
  await p.click(".view3d-btn[aria-label*='tall']");
  await p.click(".project-viewer button:has-text('Try colors')");
  await p.waitForSelector(".color-preview-canvas canvas");
}
/** Nothing cut off at the side, the model big enough to see, and every control reachable. */
async function tryColorsFits(p) {
  const wrong = await p.evaluate(() => {
    const m = document.querySelector(".project-viewer"), c = document.querySelector(".color-preview-canvas canvas").getBoundingClientRect();
    if (m.scrollWidth > m.clientWidth + 1) return "wider than its dialog";
    if (c.height > innerHeight) return "the pictures don't fit on the screen together";
    for (let e = document.querySelector(".color-preview-canvas-wrap"); e && e !== m; e = e.parentElement)
      if (e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).overflowY === "hidden") return `${e.className} cuts something off`;
    if (c.height < 200 || c.width < 200) return `the model is only ${Math.round(c.width)} × ${Math.round(c.height)}`;
    const last = [...document.querySelectorAll(".color-preview-row")].at(-1);
    if (!last) return "";
    last.scrollIntoView({ block: "end" });
    const r = last.getBoundingClientRect();
    document.querySelector(".color-preview-row").scrollIntoView({ block: "center" });
    return r.bottom > innerHeight + 1 || r.top < 0 ? "the last filament can't be reached" : "";
  });
  if (wrong) throw new Error(`Try colors: ${wrong}`);
}
/**
 * The side panel as a drawer: its tabs and × must be on top. iPhones layer everything
 * inside the page's scrolling box under the top bar; Chromium doesn't, so act it out.
 */
async function drawerOnTop(p, opener) {
  if (!(await p.locator(opener).isVisible())) return;
  const like = await p.addStyleTag({ content: ".main { position: relative; z-index: 0; }" });
  try {
    await p.click(opener);
    await p.waitForSelector(".vault-tree-panel.mobile-open");
    const hidden = await p.evaluate(() =>
      [...document.querySelectorAll(".mobile-open .vault-tab, .mobile-open .vault-tree-close")]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })
        .map((b) => b.textContent.trim()));
    if (hidden.length) throw new Error(`covered in the side panel: ${hidden.join(", ")}`);
  } finally {
    await like.evaluate((e) => e.remove());
  }
}
/** Pages, by the name on the tab bar or in the menu, with a step to take there. */
const PAGES = [
  { name: "home", nav: "Home" },
  { name: "shopping", nav: "Shopping" },
  { name: "monitor", nav: "Printer monitor" },
  { name: "monitor-printer", nav: "Printer monitor", then: (p) => p.click(".live-mini >> nth=0") },
  { name: "printer-check", nav: "My printers", then: async (p) => {
    await p.click(".pcard >> nth=1");
    await p.click("button:text-is('Edit') >> nth=0");
    await p.click("button:has-text('Check my printer')");
    await p.fill(".printer-check input", "192.168.1.50");
    await p.click("button:text-is('Check the printer')");
    await p.click(".check-part summary >> nth=0");
    await p.waitForTimeout(150);
    const wide = await p.evaluate(() => { const m = document.querySelector(".printer-check"); return m.scrollWidth > m.clientWidth + 1; });
    if (wide) throw new Error("the printer check is wider than its dialog");
  } },
  { name: "camera-full", nav: "Printer monitor", then: async (p) => {
    await p.click(".live-mini >> nth=0");
    await p.click("button[aria-label='Full screen']");
    await p.waitForTimeout(300);
    // The close button must not be covered by the camera overlay.
    const hit = await p.evaluate(() => {
      const x = document.querySelector(".zoom-bar button[aria-label='Close full screen']").getBoundingClientRect();
      return [...document.querySelectorAll(".zoom-view .ov-box")].some((b) => { const r = b.getBoundingClientRect(); return r.width && r.left < x.right && r.right > x.left && r.top < x.bottom && r.bottom > x.top; });
    });
    await p.keyboard.press("Escape");
    if (hit) throw new Error("the camera overlay covers the full-screen close button");
  } },
  { name: "wall", nav: "Printer monitor", then: (p) => p.click("button:has-text('All cameras')") },
  { name: "wall-full", nav: "Printer monitor", then: async (p) => {
    await p.click("button:has-text('All cameras')");
    await p.click("button:has-text('Full screen')");
    await p.waitForTimeout(300);
    // Nothing (the app's top bar, the tab bar, a tile) may sit on the close button.
    const top = await p.evaluate(() => {
      const b = document.querySelector(".wall-exit");
      const r = b.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b;
    });
    await p.click(".wall-exit");
    if (!top) throw new Error("something covers the full-screen wall's close button");
  } },
  { name: "monitor-full-flow", nav: "Printer monitor", then: async (p) => {
    const checkFull = async (step, exitSel) => {
      const res = await p.locator(exitSel).first().evaluate((b) => {
        const fs = document.documentElement.classList.contains("monitor-fullscreen");
        const vis = (q) => {
          const el = document.querySelector(q);
          if (!el) return false;
          const st = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
        };
        const barsHidden = !vis(".phone-bar") && !vis(".tab-bar") && !vis(".sidebar");
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const exitTop = hit === b || b.contains(hit);
        return { fs, barsHidden, exitTop, why: exitTop ? "" : `covered by ${hit?.tagName ?? "none"}.${hit?.className ?? ""}` };
      });
      if (!res.fs) throw new Error(`${step}: monitor-fullscreen class missing`);
      if (!res.barsHidden) throw new Error(`${step}: app bars still visible in full screen`);
      if (!res.exitTop) throw new Error(`${step}: exit button ${res.why}`);
    };
    await p.click(".page-head button:has-text('Full screen')");
    await p.waitForTimeout(250);
    await checkFull("monitor", ".page-head button:has-text('Exit')");
    await p.click(".live-mini >> nth=0");
    await p.waitForTimeout(250);
    await checkFull("printer", ".page-head button:has-text('Exit')");
    await p.click(".page-head button[aria-label='All watched printers']");
    await p.waitForTimeout(250);
    await checkFull("monitor-back", ".page-head button:has-text('Exit')");
    await p.click(".page-head button:has-text('Exit')");
    await p.waitForTimeout(250);
    await p.click("button:has-text('All cameras')");
    await p.waitForTimeout(250);
    await p.click("button:has-text('Full screen')");
    await p.waitForTimeout(250);
    await checkFull("all-cameras", ".wall-exit");
    await p.click(".wall-exit");
    await p.waitForTimeout(250);
    const exited = await p.evaluate(() => !document.documentElement.classList.contains("monitor-fullscreen") && !document.fullscreenElement);
    if (!exited) throw new Error("exit: still in full screen after closing All cameras");
  } },
  { name: "start-print", nav: "Printer monitor", then: async (p) => {
    await p.click(".live-mini:has-text('H2D')");
    await p.click("button:has-text('Print a file')");
    await p.waitForSelector(".start-row");
    const hasPrinterTl = await p.locator(".start-options:has-text('Printer timelapse')").count();
    const hasSpoolbookTl = await p.locator(".start-options:has-text('SpoolBook timelapse')").count();
    if (!hasPrinterTl || !hasSpoolbookTl) throw new Error("expected both Printer timelapse and SpoolBook timelapse checkboxes in Start print dialog");
  } },
  { name: "printers", nav: "My printers" },
  { name: "printer-mixes", nav: "My printers", then: async (p) => {
    await p.click(".pcard >> nth=0");
    await p.waitForSelector(".suggested-mixes-summary");
    await p.click(".suggested-mixes-summary");
    await p.waitForSelector(".mix-item");
    await p.click("button:has-text('Find closest')");
    await p.waitForSelector(".mix-closest-result");
  } },
  { name: "filaments", nav: "My filaments", then: async (p) => {
    await showMine(p, "Filaments");
    await p.waitForSelector(".mf-body .list-row");
  } },
  { name: "filaments-detail", nav: "My filaments", then: async (p) => {
    await showMine(p, "Filaments");
    await p.click(".mf-body .list-row >> nth=1");
    await p.waitForSelector(".mf-body .detail .spool-item, .mf-body .detail h2");
  } },
  { name: "spools", nav: "My filaments", then: async (p) => {
    await showMine(p, "Spools");
    await p.waitForSelector(".sv-row[data-spool]");
  } },
  { name: "spool-dates", nav: "My filaments", then: async (p) => {
    // Phones can't empty a date box themselves: the × must, and it must be reachable.
    await showMine(p, "Spools");
    await p.click(".sv-row[data-spool] .sv-open >> nth=0");
    const field = p.locator(".spool-detail label.field:has(.date-input)").filter({ hasText: "Opened" });
    await field.locator("input").fill("2026-12-01");
    await field.locator(".date-clear").click();
    if (await field.locator("input").inputValue()) throw new Error("the × didn't clear the opened date");
    if (await field.locator(".date-clear").count()) throw new Error("an empty date still has a ×");
    await field.locator("input").fill("2026-12-01");
    if (await p.evaluate(() => { const m = document.querySelector(".spool-detail"); return m.scrollWidth > m.clientWidth + 1; })) throw new Error("the spool's details are wider than their dialog");
  } },
  { name: "spools-several", nav: "My filaments", then: async (p) => {
    await showMine(p, "Spools");
    // A phone shows the tick boxes after Select.
    const select = p.locator(".sv-count button:text-is('Select')");
    if (await select.count()) await select.click();
    for (const i of [0, 1]) await p.click(`.sv-row[data-spool] .sv-tick >> nth=${i}`);
    const bad = await p.evaluate(() => {
      if (!document.querySelector(".sv-count").textContent.includes("2 selected")) return "ticking two spools didn't select two";
      const dried = [...document.querySelectorAll(".sv-bar button, .sv-side button")].find((b) => b.textContent.startsWith("Dried"));
      const r = dried?.getBoundingClientRect();
      if (!r) return "no Dried button for the ticked spools";
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top === dried ? null : "something covers the actions for the ticked spools";
    });
    if (bad) throw new Error(bad);
  } },
  { name: "spools-change", nav: "My filaments", then: async (p) => {
    await showMine(p, "Spools");
    const select = p.locator(".sv-count button:text-is('Select')");
    if (await select.count()) await select.click();
    await p.click(".sv-row[data-spool] .sv-tick >> nth=0");
    const more = p.locator(".sv-bar button:text-is('More…')");
    if (await more.count()) await more.click();
    await p.waitForSelector(".sv-form");
  } },
  { name: "filaments-filters", nav: "My filaments", then: async (p) => {
    await drawerOnTop(p, ".mf-filter-btn");
    await p.waitForSelector(".fs-filters");
  } },
  { name: "quick-actions", nav: "Home", then: (p) => p.click(".home-tile >> text=Quick actions") },
  { name: "locations", nav: "Locations" },
  { name: "vault", nav: "Vault" },
  { name: "vault-drawer", nav: "Vault", then: (p) => drawerOnTop(p, ".page-head .vault-tree-toggle-mob") },
  { name: "vault-list", nav: "Vault", then: async (p) => {
    await p.click(".vault-view-toggle button:has-text('List')");
    await p.waitForSelector(".vault-list-row");
  } },
  { name: "vault-list-quick-pick", nav: "Vault", then: async (p) => {
    await p.click(".vault-view-toggle button:has-text('List')");
    await p.waitForSelector(".vault-list-row");
    const phoneBtn = p.locator(".vault-cols-phone-btn");
    if (await phoneBtn.isVisible()) {
      await phoneBtn.click();
    } else {
      await p.locator(".vault-cols-arrow").click();
    }
    await p.waitForSelector(".vault-cols-menu");
  } },
  { name: "vault-list-columns-editor", nav: "Vault", then: async (p) => {
    await p.click(".vault-view-toggle button:has-text('List')");
    await p.waitForSelector(".vault-list-row");
    const mainBtn = p.locator(".vault-cols-main");
    if (await mainBtn.isVisible()) {
      await mainBtn.click();
      await p.waitForSelector(".vault-cols-modal");
      // Reorder with the pointer: drag Designer onto Category, then drag it back.
      const order = () => p.evaluate(() => [...document.querySelectorAll("[data-col-row]")].slice(0, 3).map((r) => r.dataset.colRow).join());
      const drag = async (from, to) => {
        const a = await p.locator(`[data-col-row='${from}'] .vault-cols-grip`).boundingBox();
        const b = await p.locator(`[data-col-row='${to}'] .vault-cols-grip`).boundingBox();
        await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await p.mouse.down();
        await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
        await p.mouse.up();
        await p.waitForTimeout(100);
      };
      const before = await order();
      await drag("designer", "category");
      const moved = await order();
      if (moved !== "title,designer,category") throw new Error(`dragging a column didn't reorder it: ${before} -> ${moved}`);
      await drag("designer", "category");
      if ((await order()) !== before) throw new Error("dragging a column back didn't restore the order");
    } else {
      await p.locator(".vault-cols-phone-btn").click();
      await p.waitForSelector(".vault-cols-menu");
    }
  } },
  { name: "vault-tree", nav: "Vault", then: async (p) => {
    const gridBtn = p.locator(".vault-view-toggle button:has-text('Grid')");
    if (await gridBtn.isVisible()) await gridBtn.click();
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible()) {
      await mob.click();
    } else if (!(await p.locator(".vault-tree-panel").isVisible())) {
      await p.locator(".vault-rail-tab >> nth=0").click();
    }
    await p.waitForSelector(".vault-tree-panel");
  } },
  { name: "vault-tools", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible() && !(await p.locator(".vault-tree-panel.mobile-open").isVisible())) await mob.click();
    // Put away and back again, where the panel is not a drawer.
    const hide = p.locator(".vault-side-hide");
    if (await hide.isVisible()) {
      await hide.click();
      await p.click(".vault-rail-tab:has-text('Tools')");
    } else await p.click(".vault-tab:has-text('Tools')");
    await p.waitForSelector(".vault-tools");
    const wide = await p.evaluate(() => { const m = document.querySelector(".vault-tree-panel"); return m.scrollWidth > m.clientWidth + 1; });
    if (wide) throw new Error("the Tools tab is wider than its panel");
  } },
  { name: "transmogrify-preview", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible() && !(await p.locator(".vault-tree-panel.mobile-open").isVisible())) await mob.click();
    await p.click(".vault-tab:has-text('Tools')");
    await p.click(".vault-tool:has-text('Transmogrify a file')");
    await p.click("button:has-text('Preview the plates')");
    // The chosen printer's bed, not the sample project's 256 mm one.
    await p.waitForSelector(".project-viewer-foot:has-text('Bed 350 × 350 mm')");
    const wide = await p.evaluate(() => { const m = document.querySelector(".project-viewer"); return m.scrollWidth > m.clientWidth + 1; });
    if (wide) throw new Error("the plate preview is wider than its dialog");
  } },
  { name: "vault-folders-tab", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible() && !(await p.locator(".vault-tree-panel.mobile-open").isVisible())) await mob.click();
    await p.click(".vault-tab:has-text('Folders')");
    await p.waitForSelector(".vault-tree");
  } },
  { name: "vault-edited", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible() && !(await p.locator(".vault-tree-panel.mobile-open").isVisible())) await mob.click();
    await p.click(".vault-tree-shortcut:has-text('Recently edited')");
    await p.waitForSelector(".vault-tree-crumb:has-text('Recently edited')");
    // Only the changed sample model: the others were added and never edited.
    const titles = await p.locator(".vault-card .vault-title").allTextContents();
    if (titles.join() !== "Swing Bin") throw new Error(`Recently edited shows: ${titles.join(", ") || "nothing"}`);
    if (await mob.isVisible()) await mob.click();
    await p.click(".vault-tree-shortcut:has-text('All models')");
  } },
  { name: "vault-model", nav: "Vault", then: async (p) => {
    const close = p.locator(".vault-tree-close");
    if (await close.isVisible()) await close.click();
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.waitForSelector(".vault-desc");
    await p.waitForSelector(".vault-desc-toggle");
    // Description and long links must stay inside the About card.
    const boxCheck = await p.evaluate(() => {
      const card = document.querySelector(".vault-facts")?.getBoundingClientRect();
      const desc = document.querySelector(".vault-desc")?.getBoundingClientRect();
      const link = document.querySelector(".vault-desc-link");
      const linkRect = link?.getBoundingClientRect();
      return {
        ok: Boolean(card && desc && link && desc.right <= card.right + 1 && (!linkRect || linkRect.right <= card.right + 1)),
        href: link?.getAttribute("href") ?? "",
        collapsedH: desc ? Math.round(desc.height) : 0,
      };
    });
    if (!boxCheck.ok) throw new Error("vault description or link overflows its card");
    if (boxCheck.href.endsWith(")") || boxCheck.href.endsWith(".") || boxCheck.href.endsWith(",")) {
      throw new Error(`vault description link kept trailing punctuation: ${boxCheck.href}`);
    }
    const toggle = p.locator(".vault-desc-toggle");
    await toggle.click();
    await p.waitForTimeout(100);
    const expandedCheck = await p.evaluate(() => {
      const card = document.querySelector(".vault-facts")?.getBoundingClientRect();
      const desc = document.querySelector(".vault-desc")?.getBoundingClientRect();
      const btn = document.querySelector(".vault-desc-toggle")?.textContent?.trim() ?? "";
      return {
        btn,
        expandedH: desc ? Math.round(desc.height) : 0,
        inside: Boolean(card && desc && desc.right <= card.right + 1),
      };
    });
    if (expandedCheck.btn !== "Show less" || expandedCheck.expandedH <= boxCheck.collapsedH || !expandedCheck.inside) {
      throw new Error(`Show more did not expand cleanly: ${JSON.stringify(expandedCheck)}`);
    }
    await toggle.click();
    await p.waitForTimeout(100);
    const collapsedAgain = await toggle.textContent();
    if (collapsedAgain?.trim() !== "Show more") {
      throw new Error(`Show less did not collapse back: ${collapsedAgain}`);
    }
    // The 3D badge beside a project's name opens the viewer.
    await p.locator(".view3d-btn").first().click();
    await p.waitForSelector(".model-viewer");
    await p.locator(".model-viewer button:has-text('Close')").first().click();
    await p.waitForSelector(".model-viewer", { state: "detached" });
  } },
  { name: "vault-model-tree", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible()) {
      await mob.click();
    } else if (!(await p.locator(".vault-tree-panel").isVisible())) {
      await p.locator(".vault-rail-tab >> nth=0").click();
    }
    await p.waitForSelector(".vault-tree-panel");
  } },
  { name: "vault-drawer", nav: "Vault", then: async (p) => {
    const mob = p.locator(".vault-tree-toggle-mob");
    if (await mob.isVisible()) {
      if (!(await p.locator(".vault-tree-panel.mobile-open").isVisible())) {
        await mob.click();
      }
      await p.waitForSelector(".vault-tree-panel.mobile-open");
      // Its × must close it; then open it again for the check.
      const x = p.locator(".vault-tree-close");
      if (await x.isVisible()) {
        await x.click();
        await p.waitForSelector(".vault-tree-panel.mobile-open", { state: "detached", timeout: 3000 });
        await mob.click();
        await p.waitForSelector(".vault-tree-panel.mobile-open");
      }
    } else {
      if (!(await p.locator(".vault-tree-panel").isVisible())) {
        await p.locator(".vault-rail-tab >> nth=0").click();
      }
      await p.waitForSelector(".vault-tree-panel");
    }
  } },
  { name: "vault-move-picker", nav: "Vault", then: async (p) => {
    const close = p.locator(".vault-tree-close");
    if (await close.isVisible()) await close.click();
    await p.click("button:has-text('Move to…')");
    await p.waitForSelector(".vault-move-picker");
  } },
  { name: "vault-move-confirm", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('Move to…')");
    await p.waitForSelector(".vault-move-picker");
    await p.click(".vault-move-pick:not(:disabled) >> nth=0");
    await p.waitForSelector(".vault-move-confirm");
  } },
  { name: "media", nav: "Media", then: async (p) => {
    await p.waitForSelector(".media-card");
    // With more pictures than fit, the page must scroll.
    const scrolls = await p.evaluate(() => {
      const page = document.querySelector(".media-page");
      const tall = document.createElement("div");
      tall.style.cssText = "height:3000px;flex:none";
      page.append(tall);
      page.scrollTop = 500;
      const ok = page.scrollTop > 0;
      page.scrollTop = 0;
      tall.remove();
      return ok;
    });
    if (!scrolls) throw new Error("the Media page doesn't scroll");
  } },
  // Phones and tablets: the Help book sits in the top bar beside the page name, never in a row of its own.
  ...["My printers", "My filaments", "Printer monitor", "Media", "Trash", "Print setup", "Lore", "Labels"].map((nav) => ({
    name: `help-book-${nav.toLowerCase().replace(" ", "-")}`, nav, then: async (p) => {
      const bad = await p.evaluate(() => {
        const seen = [...document.querySelectorAll(".page-help-book")].filter((e) => e.getBoundingClientRect().width);
        if (seen.length !== 1) return `${seen.length} help books show`;
        const inBar = !!seen[0].closest(".phone-bar");
        if (inBar !== document.documentElement.classList.contains("dock")) return "the help book is in the wrong place";
        const name = document.querySelector(".phone-title");
        return inBar && name.scrollWidth > name.clientWidth + 1 ? "the page name is cut short" : null;
      });
      if (bad) throw new Error(bad);
    } })),
  { name: "media-lightbox", nav: "Media", then: async (p) => {
    await p.waitForSelector(".media-card");
    await p.click(".media-card >> nth=0");
    await p.waitForSelector(".media-lightbox");
  } },
  { name: "media-timelapse-player", nav: "Media", then: async (p) => {
    await p.waitForSelector(".media-card-tl");
    await p.click(".media-card-tl .media-card-open >> nth=0");
    await p.waitForSelector(".tl-modal");
    await p.waitForSelector(".tl-controls");
  } },
  { name: "media-timelapse-export", nav: "Media", then: async (p) => {
    await p.waitForSelector(".media-card-tl");
    await p.click(".media-card-tl button:has-text('Make video') >> nth=0");
    await p.waitForSelector(".tl-export-modal");
    // The window scrolls its own overflow, so the general check can't see a cut-off button.
    const cut = await p.evaluate(() => {
      const m = document.querySelector(".tl-export-modal").getBoundingClientRect();
      return [...document.querySelectorAll(".tl-export-footer button")].some((b) => b.getBoundingClientRect().right > m.right);
    });
    if (cut) throw new Error("an export window button is cut off");
  } },
  { name: "vault-crop", nav: "Vault", then: async (p) => {
    const back = p.locator("button:has-text('‹ Vault')");
    if (await back.isVisible().catch(() => false)) await back.click();
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.waitForSelector(".vault-print-pics");
    await p.click(".vault-print-pics button:has-text('Use as model picture') >> nth=0");
    await p.waitForSelector(".crop-stage");
  } },
  { name: "vault-kit", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Dragon Kit')");
  } },
  { name: "vault-parts-edit", nav: "Vault", then: async (p) => {
    await p.click(".vault-part-check >> nth=0");
    await p.click(".vault-part-check >> nth=1");
    await p.click("button:has-text('Edit 2 parts')");
    await p.waitForSelector(".modal h2:has-text('Edit 2 parts')");
  } },
  { name: "vault-viewer", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-table button:has-text('3D') >> nth=0");
    await p.waitForSelector(".model-viewer-foot");
  } },
  { name: "try-colors-compare", nav: "Vault", then: async (p) => {
    await openTryColors(p);
    await p.waitForSelector(".color-preview-label:has-text('Gray')");
    await p.locator(".color-preview-canvas-wrap").scrollIntoViewIfNeeded();
    await tryColorsFits(p);
  } },
  { name: "try-colors-play", nav: "Vault", then: async (p) => {
    await openTryColors(p);
    await p.click("button:has-text('Play with colors')");
    await p.waitForSelector(".color-preview-row.mix");
    await tryColorsFits(p);
  } },
  { name: "try-colors-window", nav: "Vault", then: async (p) => {
    await openTryColors(p);
    await p.click("button:has-text('Play with colors')");
    const button = p.locator(".project-viewer .modal-full");
    // A phone's dialogs fill the screen already, so the button isn't there.
    if (!(await button.isVisible())) return;
    const size = () => p.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const m = r(".project-viewer"), o = r(".overlay"), c = r(".color-preview-canvas canvas");
      return { fills: Math.abs(m.width - o.width) < 1 && Math.abs(m.height - o.height) < 1, canvas: c.width * c.height };
    });
    await p.waitForTimeout(300); // the picture is resized a moment after its box
    const before = await size();
    await button.click();
    await p.waitForTimeout(300);
    const after = await size();
    if (before.fills || !after.fills) throw new Error("the 3D viewer doesn't fill the window");
    if (after.canvas < before.canvas) throw new Error("the model got smaller when the viewer filled the window");
    await tryColorsFits(p);
    // Esc goes back to the sheet, with the colors kept, and doesn't close it.
    await p.keyboard.press("Escape");
    if ((await size()).fills || !(await p.locator(".color-preview-row").count())) throw new Error("Esc didn't go back to the sheet");
    await button.click();
    await p.waitForTimeout(300);
  } },
  { name: "vault-gcode-plates", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-ready button:has-text('Preview') >> nth=0");
    await p.waitForSelector(".gcode-plate");
  } },
  { name: "vault-gcode", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-ready button:has-text('Preview') >> nth=0");
    await p.click(".gcode-plate >> nth=0");
    await p.waitForSelector(".gcode-layer-range");
  } },
  { name: "vault-work-action", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    const sel = p.locator(".vault-do select").first();
    if (await sel.count()) await sel.selectOption({ index: 1 });
    await p.click(".vault-do button >> nth=0");
    await p.waitForSelector(".modal-foot");
  } },
  { name: "vault-edit-file", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-table .vault-name >> nth=0");
    await p.click(".project-sheet button:has-text('Edit…')");
    await p.waitForSelector(".modal h2:has-text('Edit')");
  } },
  { name: "vault-slice", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-table button:has-text('Details…') >> nth=0");
    await p.waitForSelector(".project-sheet .sheet-plate");
    await p.click(".project-sheet button:has-text('Slice…')");
    await p.waitForSelector(".modal h2:has-text('Slice')");
    await p.click(".modal:has(h2:has-text('Slice ')) .modal-foot button.primary");
    // The preview's slice can finish before we look: running or done both count.
    await p.waitForSelector(".vault-slice-bar, .modal:has-text('Sliced in')");
  } },
  { name: "vault-project-sheet", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Swing Bin')");
    await p.click(".vault-table .vault-name >> nth=0");
    await p.waitForSelector(".project-sheet .sheet-plate");
  } },
  { name: "vault-add-parts", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click(".vault-card:has-text('Dragon Kit')");
    await p.click("button:has-text('+ Add parts')");
    await p.waitForSelector(".vault-add-list");
  } },
  { name: "vault-add", nav: "Vault", then: async (p) => {
    await p.click("button:has-text('‹ Vault')");
    await p.click("button:has-text('+ Add model')");
    await p.click("button:has-text('Choose a folder')");
    await p.waitForSelector(".vault-add-body");
  } },
  { name: "lore-drawer", nav: "Printer monitor", then: (p) => p.click(".wizard-bell >> visible=true") },
  { name: "vault-3mf-details", nav: "Vault", then: async (p) => {
    await p.click("text=Swing Bin");
    await p.click("button:has-text('Details…') >> nth=0");
    await p.waitForSelector(".sheet-plate");
    // Each plate card's text must stay inside its card.
    const spill = await p.evaluate(() => [...document.querySelectorAll(".sheet-plate")].some((c) => {
      const r = c.getBoundingClientRect();
      return [...c.querySelectorAll("*")].some((e) => { const q = e.getBoundingClientRect(); return q.width && q.right > r.right + 1; });
    }));
    if (spill) throw new Error("text runs past the right edge of a plate card");
  } },
  { name: "device-settings-help", nav: "Device Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Help')");
    await p.waitForSelector(".help-book-article");
  } },
  { name: "device-settings-help-diagram", nav: "Device Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Help')");
    await p.waitForSelector(".help-book");
    const chaptersBtn = p.locator(".help-chapters-btn >> visible=true");
    if (await chaptersBtn.count()) await chaptersBtn.click();
    await p.click(".help-book-link:has-text('Where your files live')");
    await p.waitForSelector(".help-book-article .md-svg svg");
  } },
  { name: "device-settings-help-credits", nav: "Device Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Help')");
    await p.waitForSelector(".help-book");
    const chaptersBtn = p.locator(".help-chapters-btn >> visible=true");
    if (await chaptersBtn.count()) await chaptersBtn.click();
    await p.click(".help-book-link:has-text('Projects, artwork, and licenses')");
    await p.waitForSelector(".credits-page");
  } },
  { name: "device-settings-help-search", nav: "Device Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Help')");
    await p.waitForSelector(".help-book-search");
    await p.fill(".help-book-search", "Tailscale");
    await p.waitForSelector(".help-result-card");
  } },
  { name: "device-settings", nav: "Device Settings" },
  { name: "device-settings-scanning", nav: "Device Settings", then: (p) => p.click(".settings-nav-item:has-text('Scanning and labels')") },
  { name: "device-settings-camera-view", nav: "Device Settings", then: (p) => p.click(".settings-nav-item:has-text('Camera view')") },
  { name: "device-settings-notifications", nav: "Device Settings", then: (p) => p.click(".settings-nav-item:has-text('Notifications')") },
  { name: "device-settings-about", nav: "Device Settings", then: (p) => p.click(".settings-nav-item:has-text('Updates and About')") },
  { name: "hub-settings", nav: "Hub Settings" },
  { name: "hub-settings-paired", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Paired devices')") },
  { name: "hub-settings-familiars", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Familiars')") },
  { name: "hub-settings-library", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Library')") },
  { name: "hub-settings-library-move-check", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Library')");
    await p.click("button:has-text('Move library…')");
    await p.waitForSelector(".move-lib-modal");
    await p.fill(".move-lib-preview-form input", "~/SpoolBook_Library");
    await p.click(".move-lib-preview-form button[type='submit']");
    await p.waitForSelector(".move-lib-summary");
  } },
  { name: "hub-settings-library-move-problem", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Library')");
    await p.click("button:has-text('Move library…')");
    await p.waitForSelector(".move-lib-modal");
    await p.fill(".move-lib-preview-form input", "/Volumes/SmallUSB/full");
    await p.click(".move-lib-preview-form button[type='submit']");
    await p.waitForSelector(".move-lib-modal .notice.error");
  } },
  { name: "hub-settings-track", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('What to track')") },
  { name: "hub-settings-vault", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Vault')") },
  { name: "hub-settings-watching", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Watching prints')") },
  { name: "hub-settings-plates", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Plates and pictures')");
    // The rule is saved in the library and stays chosen.
    const rule = p.locator("label:has-text('Back to Idle') select");
    await rule.selectOption("either");
    await p.waitForTimeout(200);
    if ((await rule.inputValue()) !== "either" || (await rule.isDisabled())) throw new Error("the finished rule wasn't kept");
  } },
  { name: "hub-settings-plugins", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Plug-ins')") },
  { name: "hub-settings-plugins-open", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Plug-ins')");
    await p.click(".plugin-open:has-text('Print webhook')");
    await p.waitForSelector(".plugin-wants");
  } },
  { name: "hub-settings-plugins-tabs", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Plug-ins')");
    await p.click(".plugin-open:has-text('Bench scale')");
    if (!(await p.textContent(".plugin-tabs .on")).includes("Needed")) throw new Error("the form doesn't open on the tab that needs something");
    await p.fill(".plugin-form input", "http://192.168.1.30");
    await p.click(".plugin-tabs button:has-text('Spools')");
    await p.waitForSelector(".plugin-form :text('Round to 5 g')");
    // What was typed on the other tab is still there, and Save is for all tabs.
    if (!(await p.textContent(".plugin-tabs button:has-text('Scale')")).includes("Not saved")) throw new Error("a tab with changes doesn't say so");
    if (await p.locator(".plugin-form button.primary").isDisabled()) throw new Error("changes on another tab can't be saved");
    await p.click(".plugin-tabs button:has-text('Messages')");
    if ((await p.locator(".plugin-group").count()) !== 2) throw new Error("the settings aren't in their groups");
  } },
  { name: "hub-settings-plugins-add", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Plug-ins')");
    await p.click("button:has-text('Add plug-ins')");
    await p.waitForSelector(".plugin-offer");
  } },
  { name: "hub-settings-plugins-consent", nav: "Hub Settings", then: async (p) => {
    await p.click(".settings-nav-item:has-text('Plug-ins')");
    await p.click("button:has-text('Install from a file')");
    await p.waitForSelector(".plugin-consent");
    if (!(await p.locator(".plugin-consent button.primary").isDisabled())) throw new Error("a file nobody checked can be installed without saying so");
  } },
  { name: "share-enchantments", nav: "Print setup", then: async (p) => {
    await p.click("[role=tab]:has-text('Enchantments'), .tabs button:has-text('Enchantments')");
    await p.click(".recipe-open:has-text('Good ironing')");
    await p.click("button:has-text('Duplicate')");
    await p.click("button.primary:has-text('Save')");
    await p.click("button:has-text('Share…')");
    await p.waitForSelector(".share-ench");
    await p.click(".share-ench .plugin-want");
    for (const i of await p.locator(".share-ench .field input").all()) await i.fill("Smooth minis");
    await p.waitForSelector("a:has-text('Submit for everyone')");
  } },
  { name: "hub-settings-sensors", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Sensors')") },
  { name: "hub-settings-notifications", nav: "Hub Settings", then: (p) => p.click(".settings-nav-item:has-text('Notifications')") },
  // Last: the page is loaded again as the phone app shows it, with its own connection button.
  { name: "native-button", nav: "Home", then: async (p) => {
    await p.addInitScript(() => { window.spoolbookNative = { connectionButton: true, connectionButtonRoom: (r) => { window.__room = r; } }; });
    await p.reload();
    await p.waitForSelector(".main", { timeout: 20000 });
    if (!(await p.locator(".phone-bar").isVisible())) return;
    await p.waitForTimeout(500);
    await open(p, "Home");
    const room = () => p.waitForTimeout(400).then(() => p.evaluate(() => window.__room ?? null));
    const hit = await p.evaluate(() => {
      const r = document.querySelector(".hub-link-spacer").getBoundingClientRect();
      if (r.width < 44 || r.height < 44) return `it is only ${r.width} x ${r.height}`;
      const on = [...document.querySelectorAll(".phone-bar > :not(.hub-link-spacer)")].find((e) => { const b = e.getBoundingClientRect(); return b.width && b.height && Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1; });
      return on && `${on.className} overlaps it`;
    });
    if (hit) throw new Error(`the room for the app's connection button: ${hit}`);
    if (!(await room())) throw new Error("the app isn't told where its connection button goes");
    await p.click(".home-tile >> text=Quick actions");
    await p.waitForSelector(".modal-scrim, .overlay, .modal", { timeout: 3000 }).catch(() => {});
    const covered = await p.evaluate(() => { const r = document.querySelector(".hub-link-spacer").getBoundingClientRect(); return !document.elementFromPoint(r.left + 22, r.top + 22)?.classList.contains("hub-link-spacer"); });
    if (covered && (await room())) throw new Error("the app's connection button would float over a dialog");
  } },
];

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });

process.env.SPOOLBOOK_PREVIEW_DIR = join(here, "preview");
const server = await createServer({ root: join(here, "..", ".."), server: { port: 1420, strictPort: false }, logLevel: "error" });
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await chromium.launch();
const problems = [];
const runSize = async (size) => {
  let at = "start";
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    hasTouch: Boolean(size.hasTouch),
    isMobile: Boolean(size.isMobile),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => problems.push(`${size.name}: page error: ${e.message}`));
  try {
    await page.goto(url);
    await page.waitForSelector(".main", { timeout: 20000 });
    await page.waitForTimeout(800);
    for (const pg of PAGES) {
      at = pg.name;
      if (!(await open(page, pg.nav))) {
        if (pg.name === "home" && size.isMobile) {
          problems.push(`${size.name}/home: could not open Home`);
        }
        continue;
      }
      if (pg.then) await pg.then(page).catch((e) => problems.push(`${size.name}/${pg.name}: ${e.message.split("\n")[0]}`));
      await page.waitForTimeout(500);
      for (const o of await overflow(page)) problems.push(`${size.name}/${pg.name}: ${o}`);
      if (shots) await page.screenshot({ path: join(shots, `${size.name}-${pg.name}.png`) });
      // A step that failed in full screen must not hide the menus from the next page.
      if (await page.evaluate(() => document.documentElement.classList.contains("monitor-fullscreen"))) {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("spoolbook-exit-fullscreen")));
        await page.waitForTimeout(250);
      }
      // Close a dialog the step opened, so the next page can be reached.
      const cancel = page.locator(".overlay .modal-foot button", { hasText: "Cancel" });
      if (await cancel.count()) await cancel.last().click();
      // Every dialog still open (one may sit on another).
      const x = page.locator(".overlay .modal-x");
      for (let i = 0; i < 4 && (await x.count()); i++) await x.last().click();
      const close = page.locator(".model-viewer-head button", { hasText: "Close" });
      if (await close.count()) await close.first().click();
      if (await page.locator(".modal-scrim").isVisible().catch(() => false)) await page.keyboard.press("Escape");
      // The column list closes with a tap outside it.
      if (await page.locator(".vault-cols-arrow").isVisible().catch(() => false)) await page.mouse.click(4, 4);
      // The Lore drawer (opened from the wizard icon) closes on Escape.
      if (await page.locator(".lore-sidebar").isVisible().catch(() => false)) await page.keyboard.press("Escape");
      // The Vault folder drawer (on phones) closes on Escape.
      if (await page.locator(".vault-tree-panel.mobile-open").isVisible().catch(() => false)) await page.keyboard.press("Escape");
    }
  } catch (e) {
    if (shots) await page.screenshot({ path: join(shots, `${size.name}-stopped.png`) }).catch(() => {});
    problems.push(`${size.name}: stopped at ${at}: ${e.message.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    await context.close();
  }
};

/**
 * A small window on a computer: every page and settings page must be readable to
 * its end. A page that is taller than the window with nothing to scroll is cut off.
 */
const runComputer = async () => {
  let at = "start";
  const context = await browser.newContext({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const check = async (name) => {
    at = name;
    await page.waitForTimeout(250);
    const cut = await page.evaluate(() => {
      const main = document.querySelector(".main");
      const more = main.scrollHeight - main.clientHeight;
      return more > 1 && !/auto|scroll/.test(getComputedStyle(main).overflowY) ? more : 0;
    });
    const from = await page.evaluate(() => document.querySelector(".main").scrollTop);
    if (from > 0) problems.push(`computer / ${name}: opens ${from} px down the page`);
    if (cut) problems.push(`computer / ${name}: the last ${cut} px can't be scrolled to`);
    await page.evaluate(() => { const main = document.querySelector(".main"); main.scrollTop = main.scrollHeight; });
    if (shots) await page.screenshot({ path: join(shots, `computer-${name.replace(/\W+/g, "-")}.png`) });
  };
  try {
    await page.goto(url);
    await page.waitForSelector(".sidebar .nav-btn");
    for (const nav of await page.locator(".sidebar .nav-btn").allInnerTexts()) {
      const label = nav.split("\n")[0].trim();
      await page.locator(".sidebar .nav-btn", { hasText: label }).first().click();
      await check(label);
      const items = page.locator(".settings-nav-item");
      for (let i = 0; i < (await items.count()); i++) {
        const name = (await items.nth(i).innerText()).split("\n")[0].trim();
        // Already open, and checked above.
        if (await items.nth(i).evaluate((b) => b.classList.contains("on"))) continue;
        await items.nth(i).click();
        await check(`${label} > ${name}`);
        if (await page.locator(".help-back-btn").count()) {
          await page.click(".help-book-link:has-text('Where your files live')");
          await check(`${label} > ${name} > a long guide`);
          await page.click(".help-back-btn");
          await items.first().waitFor();
        }
      }
    }
    // The card for a Hub without a window is only on the Hub's own computer.
    for (const state of ["running", "keychain", "restart", "stopped", "unsupported"]) {
      at = `background Hub, ${state}`;
      await page.goto(`${url}?preview_background=${state}`);
      await page.locator(".sidebar .nav-btn", { hasText: "Hub Settings" }).first().click();
      const card = page.locator(".bg-hub-card");
      await card.scrollIntoViewIfNeeded();
      const wide = await page.evaluate(() => [...document.querySelectorAll(".bg-hub-card *")].some((x) => x.getBoundingClientRect().right > document.querySelector(".bg-hub-card").getBoundingClientRect().right + 1));
      if (wide) problems.push(`computer / ${at}: something spills out of the card`);
      if (shots) await card.screenshot({ path: join(shots, `computer-bg-${state}.png`) });
    }
    // Own certificate card in Hub Settings > Advanced services.
    const checkCertCard = async (label, queryStr, afterOpen) => {
      at = `own certificate, ${label}`;
      await page.goto(queryStr ? `${url}?${queryStr}` : url);
      await page.locator(".sidebar .nav-btn", { hasText: "Hub Settings" }).first().click();
      await page.locator(".settings-nav-item", { hasText: "Advanced services" }).first().click();
      const card = page.locator(".hub-cert-card");
      await card.waitFor({ state: "visible" });
      if (afterOpen) await afterOpen(card);
      await card.scrollIntoViewIfNeeded();
      const wide = await page.evaluate(() => {
        const el = document.querySelector(".hub-cert-card");
        if (!el) return true;
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll("*")].some((x) => {
          const b = x.getBoundingClientRect();
          return b.width > 0 && b.right > r.right + 1;
        });
      });
      if (wide) problems.push(`computer / ${at}: something spills out of the card`);
      if (shots) await card.screenshot({ path: join(shots, `computer-cert-${label}.png`) });
    };
    await checkCertCard("set", "preview_cert=set", async (card) => {
      await card.locator(".hub-cert-addr-item").first().waitFor({ state: "visible" });
    });
    await checkCertCard("broken", "preview_cert=broken", async (card) => {
      await card.locator(".notice.error").first().waitFor({ state: "visible" });
    });
    await checkCertCard("add-form", "", async (card) => {
      await card.locator("button:has-text('Add a certificate')").click();
      await card.locator(".hub-cert-form").waitFor({ state: "visible" });
    });
  } catch (e) {
    problems.push(`computer: stopped at ${at}: ${e.message.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    await context.close();
  }
};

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

const DEMO_PAGES = [
  { name: "home", nav: "Home" },
  { name: "shopping", nav: "Shopping" },
  { name: "monitor", nav: "Printer monitor" },
  { name: "monitor-printer", nav: "Printer monitor", then: (p) => p.click(".live-mini >> nth=0") },
  { name: "camera-full", nav: "Printer monitor", then: async (p) => {
    await p.click(".live-mini >> nth=0");
    await p.click("button[aria-label='Full screen']");
    await p.waitForTimeout(250);
    const bad = await p.evaluate(() => {
      const bar = document.querySelector(".demo-bar")?.getBoundingClientRect();
      const close = document.querySelector(".zoom-bar button[aria-label='Close full screen']")?.getBoundingClientRect();
      if (!bar || bar.height < 10) return "demo bar hidden in camera full screen";
      if (!close) return "close button missing in camera full screen";
      if (close.top < bar.bottom - 1) return "demo bar overlaps camera full-screen close button";
      return null;
    });
    await p.keyboard.press("Escape");
    if (bad) throw new Error(bad);
  } },
  { name: "wall-full", nav: "Printer monitor", then: async (p) => {
    await p.click("button:has-text('All cameras')");
    await p.click("button:has-text('Full screen')");
    await p.waitForTimeout(250);
    const bad = await p.evaluate(() => {
      const bar = document.querySelector(".demo-bar")?.getBoundingClientRect();
      const exit = document.querySelector(".wall-exit")?.getBoundingClientRect();
      if (!bar || bar.height < 10) return "demo bar hidden in wall full screen";
      if (!exit) return "wall exit button missing";
      if (exit.top < bar.bottom - 1) return "demo bar overlaps wall full-screen exit button";
      return null;
    });
    await p.click(".wall-exit");
    if (bad) throw new Error(bad);
  } },
  { name: "printers", nav: "My printers" },
  { name: "filaments", nav: "My filaments" },
  { name: "locations", nav: "Locations" },
  { name: "vault", nav: "Vault" },
  { name: "media", nav: "Media" },
  { name: "lore", nav: "Lore" },
  { name: "sites", nav: "Model sites" },
  { name: "device-settings", nav: "Device Settings" },
  { name: "hub-settings", nav: "Hub Settings" },
];

try {
  for (let i = 0; i < SIZES.length; i += CONCURRENCY) {
    await Promise.all([...SIZES.slice(i, i + CONCURRENCY).map(runSize), ...(i ? [] : [runComputer()])]);
  }
  // Rotate-and-compare: portrait -> landscape -> portrait on Home must leave no overflow and match original width.
  const rotCtx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const rotPage = await rotCtx.newPage();
  rotPage.on("pageerror", (e) => problems.push(`rotate: page error: ${e.message}`));
  await rotPage.goto(url);
  await rotPage.waitForSelector(".main", { timeout: 20000 });
  await rotPage.waitForTimeout(500);
  if (!(await open(rotPage, "Home"))) problems.push("rotate: could not open Home");
  await rotPage.waitForTimeout(300);
  const before = await rotPage.evaluate(() => ({
    vw: window.innerWidth,
    sw: document.scrollingElement.scrollWidth,
    mainW: document.querySelector(".main")?.clientWidth ?? 0,
  }));
  await rotPage.setViewportSize({ width: 852, height: 393 });
  await rotPage.waitForTimeout(400);
  for (const o of await overflow(rotPage)) problems.push(`rotate/landscape: ${o}`);
  await rotPage.setViewportSize({ width: 393, height: 852 });
  await rotPage.waitForTimeout(400);
  for (const o of await overflow(rotPage)) problems.push(`rotate/portrait-back: ${o}`);
  const after = await rotPage.evaluate(() => ({
    vw: window.innerWidth,
    sw: document.scrollingElement.scrollWidth,
    mainW: document.querySelector(".main")?.clientWidth ?? 0,
  }));
  if (after.vw !== before.vw || Math.abs(after.mainW - before.mainW) > 1 || after.sw > after.vw + 1) {
    problems.push(`rotate: width changed after round-trip (${JSON.stringify(before)} -> ${JSON.stringify(after)})`);
  }
  await rotCtx.close();

  // Demo pass: serve app/dist-demo, open every page at all 6 sizes, fail on any
  // network request outside the demo's own files, verify the DemoBar stays
  // visible without covering buttons, and run a pretend print to completion.
  await runDemoPass(browser, problems, shots);
} finally {
  await browser.close();
  await server.close();
}

if (problems.length) {
  console.error(`Layout check failed (${problems.length}):\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`Layout check passed: ${PAGES.length} pages + demo pass at ${SIZES.map((s) => `${s.width}x${s.height}`).join(", ")}.`);

/** Goes to a page from the tab bar, or from the menu (opening it on a phone). */
async function open(page, label) {
  const tab = page.locator(".tab-bar button", { hasText: label });
  if ((await tab.count()) && (await tab.first().isVisible())) return (await tab.first().click(), true);
  const more = page.locator(".tab-bar button", { hasText: "More" });
  if ((await more.count()) && (await more.first().isVisible())) await more.first().click();
  const item = page.locator(".sidebar .nav-btn", { hasText: label }).first();
  if (!(await item.isVisible())) {
    // Its section is folded: open every folded section, then try again.
    for (const s of await page.locator(".nav-section[aria-expanded=false]").all()) await s.click();
  }
  if (!(await item.count())) {
    if (await more.first().isVisible().catch(() => false)) await page.keyboard.press("Escape").then(() => page.locator(".menu-scrim").click().catch(() => {}));
    return false;
  }
  await item.click();
  return true;
}

/**
 * What runs off the right edge: the page itself scrolling sideways, or a
 * visible element ending past the screen without a scroller of its own to hold it.
 */
function overflow(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out = [];
    const root = document.scrollingElement;
    if (root.scrollWidth > vw + 1) out.push(`the page scrolls sideways (${root.scrollWidth} px wide)`);
    const main = document.querySelector(".main");
    if (main && main.scrollWidth > main.clientWidth + 1) out.push(`the page content is ${main.scrollWidth} px wide in ${main.clientWidth}`);
    const held = (el) => {
      for (let a = el.parentElement; a && a !== main && a !== document.body; a = a.parentElement) {
        const x = getComputedStyle(a).overflowX;
        if (x === "auto" || x === "scroll" || x === "hidden" || x === "clip") return true;
      }
      return false;
    };
    const seen = new Set();
    for (const el of document.querySelectorAll(".app *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= vw + 1 || r.left >= vw) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || st.position === "fixed" && el.closest(".sidebar")) continue;
      if (el.closest(".sidebar") && !document.querySelector(".app.menu-open")) continue;
      if (held(el)) continue;
      const what = `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}`;
      if (seen.has(what)) continue;
      seen.add(what);
      out.push(`${what} ends at ${Math.round(r.right)} px, past the ${vw} px screen${el.textContent ? ` ("${el.textContent.trim().slice(0, 40)}")` : ""}`);
      if (out.length > 8) break;
    }
    return out;
  });
}

/** Serves app/dist-demo statically on a localhost ephemeral port. */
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

async function checkDemoBarClearance(page) {
  return page.evaluate(() => {
    const bar = document.querySelector(".demo-bar");
    if (!bar) return "demo bar missing";
    const br = bar.getBoundingClientRect();
    if (br.height < 10 || br.width < 100) return "demo bar not visible";
    const leave = bar.querySelector(".demo-bar-leave");
    if (!leave) return "Leave the demo button missing";
    const lr = leave.getBoundingClientRect();
    if (lr.right > window.innerWidth + 1) return "Leave the demo button overflows right edge";
    // Check that the demo bar does not cover any visible button in .page-head.
    for (const btn of document.querySelectorAll(".page-head button")) {
      const r = btn.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.top < br.bottom - 1 && r.bottom > br.top + 1) {
        return `demo bar covers page-head button "${(btn.textContent || "").trim().slice(0, 30)}"`;
      }
    }
    return null;
  });
}

async function runDemoPass(browser, problems, shots) {
  const distDemo = join(here, "..", "..", "dist-demo");
  if (!existsSync(join(distDemo, "index.html"))) {
    problems.push("demo: app/dist-demo is not built (run npm --prefix app run build:demo)");
    return;
  }
  const { srv, url, origin } = await startStaticServer(distDemo);
  try {
    const runDemoSize = async (size, runFastPrint) => {
      let at = "start";
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
        hasTouch: Boolean(size.hasTouch),
        isMobile: Boolean(size.isMobile),
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", (e) => problems.push(`demo/${size.name}: page error: ${e.message}`));
      page.on("response", (res) => {
        if (res.status() === 404) {
          problems.push(`demo/${size.name}/${at}: 404 ${res.url()}`);
        }
      });
      page.on("request", (req) => {
        const u = req.url();
        if (u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("about:")) return;
        if (!u.startsWith(origin)) {
          problems.push(`demo/${size.name}/${at}: unexpected network request outside demo origin: ${u}`);
        }
      });
      try {
        if (runFastPrint) {
          await page.addInitScript(() => { window.__spoolbookDemoClockScale = 60; });
        }
        await page.goto(url);
        await page.waitForSelector(".main", { timeout: 20000 });
        await page.waitForSelector(".demo-bar", { timeout: 10000 });
        await page.waitForTimeout(400);
        for (const pg of DEMO_PAGES) {
          at = pg.name;
          if (!(await open(page, pg.nav))) continue;
          if (pg.then) {
            await pg.then(page).catch((e) => problems.push(`demo/${size.name}/${pg.name}: ${e.message.split("\n")[0]}`));
          }
          await page.waitForTimeout(300);
          const barErr = await checkDemoBarClearance(page);
          if (barErr) problems.push(`demo/${size.name}/${pg.name}: ${barErr}`);
          for (const o of await overflow(page)) problems.push(`demo/${size.name}/${pg.name}: ${o}`);
          if (shots) await page.screenshot({ path: join(shots, `demo-${size.name}-${pg.name}.png`) });
          if (await page.evaluate(() => document.documentElement.classList.contains("monitor-fullscreen"))) {
            await page.evaluate(() => window.dispatchEvent(new CustomEvent("spoolbook-exit-fullscreen")));
            await page.waitForTimeout(200);
          }
        }
        if (runFastPrint) {
          at = "fast-print";
          await open(page, "Printer monitor");
          await page.click(".live-mini:has-text('Maple')");
          await page.click("button:has-text('Print a file')");
          await page.waitForSelector(".start-row");
          await page.click(".modal-foot button.primary");
          // At 60x clock scale, a 120s demo print finishes in ~2 seconds.
          await page.waitForSelector(".live-card:has-text('Finished'), .live-detail:has-text('Finished')", { timeout: 10000 });
        }
      } catch (e) {
        problems.push(`demo/${size.name}: stopped at ${at}: ${e.message.split("\n").slice(0, 3).join(" ")}`);
      } finally {
        await context.close();
      }
    };
    for (let i = 0; i < SIZES.length; i += CONCURRENCY) {
      await Promise.all(SIZES.slice(i, i + CONCURRENCY).map((s, idx) => runDemoSize(s, i === 0 && idx === 0)));
    }
  } finally {
    await new Promise((r) => srv.close(r));
  }
}
