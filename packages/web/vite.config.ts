// Builds into the app's ui/ folder, which `radar ui` serves. `pnpm dev` runs Vite with live reload and forwards
// API calls to a running `radar ui` (see README.md for the token).
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { notices } from "./third-party-notices.ts";

const target = process.env.RADAR_UI_URL ?? "http://127.0.0.1:7420";
const token = process.env.RADAR_UI_TOKEN ?? "";
const forward = { target, changeOrigin: true, headers: { cookie: `radar_ui=${token}`, origin: target } };

export default defineConfig({
  // src/index.css imports Tailwind and tw-animate-css: their CSS is in the bundle without passing through the module graph.
  plugins: [
    react(),
    tailwindcss(),
    notices({ root: fileURLToPath(new URL(".", import.meta.url)), css: ["tailwindcss", "tw-animate-css"] }),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: fileURLToPath(new URL("../../ui", import.meta.url)), emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { proxy: { "/api": forward, "/theme.css": forward, "/logo.svg": forward } },
});
