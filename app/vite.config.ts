import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Browser-only preview: `SPOOLBOOK_PREVIEW_DIR=<dir> npm run dev` serves
// reagents.json / printers.json from that folder (made with
// `spoolbook dump-lore lore <dir>`), so the UI can be designed without Tauri.
function previewData(): Plugin {
  const dir = process.env.SPOOLBOOK_PREVIEW_DIR;
  return {
    name: "spoolbook-preview-data",
    configureServer(server) {
      if (!dir) return;
      server.middlewares.use("/__preview", async (req, res) => {
        const file = (req.url ?? "").replace(/^\//, "");
        if (!/^[a-z]+\.json$/.test(file)) {
          res.statusCode = 404;
          return res.end();
        }
        try {
          res.setHeader("Content-Type", "application/json");
          res.end(await readFile(join(dir, file)));
        } catch {
          res.statusCode = 404;
          res.end();
        }
      });
    },
  };
}

// Tauri expects a fixed dev port and doesn't want Vite to clear its output.
export default defineConfig({
  plugins: [react(), previewData()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "safari15", outDir: "dist" },
});
