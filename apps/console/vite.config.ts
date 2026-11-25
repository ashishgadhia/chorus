// The console's build. The brand kit in docs/brand is the public folder (fonts, wordmark, brand.css); the service on
// :3200 answers the API and sign-in behind the dev proxy. Built output is served by the service at /console.
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const api = process.env.CONSOLE_API ?? "http://127.0.0.1:3200";

export default defineConfig({
  plugins: [react()],
  base: "/console/",
  publicDir: fileURLToPath(new URL("../../docs/brand", import.meta.url)),
  root: here,
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { proxy: { "/api": { target: api, changeOrigin: false }, "/auth": { target: api, changeOrigin: false } } },
});
