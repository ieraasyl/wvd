// First-screen screenshots in each engine, for a human look at the PR artifact. They assert
// nothing; the layout checks are in page.spec.mjs.
import { test } from "@playwright/test";
import { join } from "node:path";
import { site, viewports } from "../helpers.mjs";

for (const [name, viewport] of Object.entries(viewports)) {
  test(`screenshot at ${name} ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.screenshot({
      path: join(
        site,
        "screenshots",
        `${info.project.name}-${viewport.width}x${viewport.height}.png`,
      ),
    });
  });
}
