import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Strict CSP for the packaged app (dev needs inline scripts for HMR, so only on build). */
const csp = (): Plugin => ({
  name: "moodix-csp",
  apply: "build",
  transformIndexHtml: (html) =>
    html.replace(
      "<!--csp-->",
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">`,
    ),
});

export default defineConfig({
  base: "./",
  plugins: [react(), csp()],
  server: { port: 5280, host: "127.0.0.1", strictPort: true },
  build: { target: "chrome130", chunkSizeWarningLimit: 900 },
  test: { environment: "node", include: ["tests/**/*.test.ts"] },
} as never);
