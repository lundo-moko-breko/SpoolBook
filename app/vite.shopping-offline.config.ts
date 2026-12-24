import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

/** Self-contained offline Shopping bundle for the phone apps (no demo data, no tokens, no network). */
export default defineConfig({
  plugins: [react()],
  base: "/",
  define: {
    __SPOOLBOOK_DEMO__: JSON.stringify(false),
    __SPOOLBOOK_DEMO_DATE__: JSON.stringify(""),
  },
  build: {
    outDir: "dist-shopping-offline",
    emptyOutDir: true,
    copyPublicDir: false,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, "offline-shopping.html"),
    },
  },
});
