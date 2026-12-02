// axe with the WCAG 2.2 AA tags, at three widths, in both color schemes, with JavaScript on
// and off, and with forced colors.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Run axe on a page. Without JavaScript, axe itself couldn't run, so the page is served
 * without its own script instead: what a visitor with JavaScript off gets. */
async function audit(page, path = "/", { pageScript = true } = {}) {
  if (!pageScript) {
    await page.route(path, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/<script type="module">[\s\S]*?<\/script>/, "");
      await route.fulfill({ response, body });
    });
  }
  await page.goto(path);
  const results = await new AxeBuilder({ page }).withTags(tags).analyze();
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

for (const width of [320, 412, 1350]) {
  for (const colorScheme of ["light", "dark"]) {
    for (const javaScriptEnabled of [true, false]) {
      test.describe(`${width}px, ${colorScheme}, JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
        test.use({ viewport: { width, height: 900 }, colorScheme });
        test("axe finds no violations", async ({ page }) => {
          expect(await audit(page, "/", { pageScript: javaScriptEnabled })).toEqual([]);
        });
      });
    }
  }
  test.describe(`${width}px, forced colors`, () => {
    test.use({ viewport: { width, height: 900 }, forcedColors: "active" });
    test("axe finds no violations", async ({ page }) => {
      expect(await audit(page)).toEqual([]);
    });
  });
}

test.describe("404 page", () => {
  for (const colorScheme of ["light", "dark"]) {
    test.describe(colorScheme, () => {
      test.use({ colorScheme });
      test("axe finds no violations", async ({ page }) => {
        expect(await audit(page, "/404-test")).toEqual([]);
      });
    });
  }
});
