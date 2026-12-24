import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Browser-only preview: `SPOOLBOOK_PREVIEW_DIR=<dir> npm run dev` serves
// reagents.json / printers.json from that folder (made with
// `spoolbook dump-lore lore <dir>`), so the UI can be designed without Tauri.
// sample.gcode.3mf there stands in for every sliced file in the G-code preview.
function previewData(): Plugin {
  const dir = process.env.SPOOLBOOK_PREVIEW_DIR;
  return {
    name: "spoolbook-preview-data",
    configureServer(server) {
      if (!dir) return;
      server.middlewares.use("/__preview", async (req, res) => {
        const file = (req.url ?? "").replace(/^\//, "");
        if (!/^[a-z-]+\.(json|gcode\.3mf)$/.test(file)) {
          res.statusCode = 404;
          return res.end();
        }
        try {
          res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "application/octet-stream");
          res.end(await readFile(join(dir, file)));
        } catch {
          res.statusCode = 404;
          res.end();
        }
      });
    },
  };
}

// Strict self-only Content-Security-Policy for the standalone demo build so it
// cannot make any network requests outside its own bundled files.
const DEMO_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'";

function demoCspPlugin(): Plugin {
  return {
    name: "spoolbook-demo-csp",
    transformIndexHtml(html) {
      return html.replace(
        "<head>",
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}" />`,
      );
    },
  };
}

import { copyFile, mkdir, readdir, rm } from "node:fs/promises";

const DEMO_PRINTER_IMAGES = new Set([
  "demo-maple-loom.webp",
  "demo-birch-corexy.webp",
  "demo-cedar-mini.webp",
]);

function demoPrintersPrunePlugin(): Plugin {
  return {
    name: "spoolbook-demo-prune-printers",
    async closeBundle() {
      const dir = resolve(__dirname, "dist-demo/printers");
      await mkdir(dir, { recursive: true });
      let entries: string[] = [];
      try {
        entries = await readdir(dir);
      } catch {
        entries = [];
      }
      await Promise.all(
        entries
          .filter((name) => !DEMO_PRINTER_IMAGES.has(name))
          .map((name) => rm(join(dir, name), { force: true, recursive: true })),
      );
      const srcDir = resolve(__dirname, "src/demo/assets/printers");
      await Promise.all(
        [...DEMO_PRINTER_IMAGES].map((name) => copyFile(join(srcDir, name), join(dir, name))),
      );
    },
  };
}

// Tauri expects a fixed dev port and doesn't want Vite to clear its output.
export default defineConfig(({ mode }) => {
  const isDemo = mode === "demo";
  return {
    base: isDemo ? "./" : "/",
    plugins: [react(), ...(isDemo ? [demoCspPlugin(), demoPrintersPrunePlugin()] : [previewData()])],
    define: {
      __SPOOLBOOK_DEMO__: JSON.stringify(isDemo),
    },
    resolve: {
      alias: {
        "@demo-backend": resolve(__dirname, isDemo ? "src/demo/backend.ts" : "src/demo/stub.ts"),
        "@demo-camera": resolve(__dirname, isDemo ? "src/demo/DemoCameraCanvas.tsx" : "src/demo/DemoCameraStub.tsx"),
      },
    },
    clearScreen: false,
    server: { port: 1420, strictPort: true, fs: { allow: [".."] }, watch: { ignored: ["**/src-tauri/**"] } },
    build: { target: "safari15", outDir: isDemo ? "dist-demo" : "dist" },
  };
});
