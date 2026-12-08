import react from "@vitejs/plugin-react";
import { type Plugin } from "vite";
import { defineConfig } from "vitest/config";

// The dev server needs inline scripts (React refresh) and a websocket; the production CSP does not allow them.
const devCsp: Plugin = {
  name: "jumuah-dev-csp",
  apply: "serve",
  transformIndexHtml: (html) =>
    html.replace(
      /(<meta http-equiv="Content-Security-Policy" content=")[^"]*(")/,
      `$1default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:5173$2`,
    ),
};

export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react(), devCsp],
  build: { outDir: "../../dist/renderer", emptyOutDir: true },
  test: {
    root: ".",
    include: ["tests/unit/**/*.test.{ts,tsx}", "tests/integration/**/*.test.ts"],
  },
});
