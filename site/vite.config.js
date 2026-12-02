import { resolve } from "node:path";
import { defineConfig } from "vite-plus";
import inlineCsp from "./plugins/inline-csp.js";

export default defineConfig({
  build: {
    // The page has no imports to preload, so skip Vite's preload polyfill.
    modulePreload: { polyfill: false },
    // Small assets would become data: URLs, which img-src 'self' blocks. Keep them files.
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        404: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
  test: {
    // Vitest runs the file checks. tests/e2e holds the Playwright checks.
    include: ["tests/unit/**/*.test.mjs"],
  },
  plugins: [inlineCsp({ template: resolve(import.meta.dirname, "headers.template") })],
});
