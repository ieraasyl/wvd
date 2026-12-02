// Browser checks against SITE_URL, or against `wrangler dev` serving dist/ when it isn't
// set. Build first: pnpm build.
//
// The page checks run in Chromium, WebKit and Firefox. axe, the served-response checks and
// the Chromium-only performance observers run in Chromium.
import { defineConfig } from "@playwright/test";

const local = !process.env.SITE_URL;

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: process.env.SITE_URL ?? "http://127.0.0.1:8787",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "webkit",
      use: { browserName: "webkit" },
      testMatch: ["page.spec.mjs", "screenshots.spec.mjs"],
    },
    {
      name: "firefox",
      use: { browserName: "firefox" },
      testMatch: ["page.spec.mjs", "screenshots.spec.mjs"],
    },
  ],
  webServer: local
    ? {
        command: "pnpm exec wrangler dev --port 8787 --ip 127.0.0.1",
        cwd: "../..",
        url: "http://127.0.0.1:8787/",
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      }
    : undefined,
});
