// The page in a real browser: first screen, layout stability, keyboard, reflow, text
// spacing, copy buttons and the page without JavaScript.
import { test, expect } from "@playwright/test";
import { viewports } from "../helpers.mjs";

/** Collect console errors and warnings for a page, for an assertion at the end. */
function watchConsole(page) {
  const messages = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") messages.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => messages.push(`pageerror: ${e.message}`));
  return messages;
}

const box = (page, selector) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height };
    });

test.describe("first screen", () => {
  for (const [name, viewport] of Object.entries({
    mobile: viewports.mobile,
    desktop: viewports.desktop,
    narrow: viewports.narrow,
  })) {
    test(`at ${viewport.width}x${viewport.height} the essentials are visible without scrolling`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      for (const selector of ["h1", ".lede", "#cmd-hero", ".note"]) {
        expect((await box(page, selector)).bottom, selector).toBeLessThanOrEqual(viewport.height);
      }
      const hero = await box(page, "svg.frame");
      if (name === "desktop") expect(hero.bottom).toBeLessThanOrEqual(viewport.height);
      else expect(hero.top + hero.height / 2).toBeLessThanOrEqual(viewport.height);
    });
  }

  for (const viewport of [viewports.mobile, viewports.desktop, viewports.wide]) {
    test(`at ${viewport.width}x${viewport.height} no storyboard image is in the first viewport`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const tops = await page
        .locator(".storyboard img")
        .evaluateAll((imgs) => imgs.map((img) => img.getBoundingClientRect().top));
      expect(tops).toHaveLength(3);
      for (const top of tops) expect(top).toBeGreaterThan(viewport.height);
    });
  }
});

test.describe("performance in Chromium", () => {
  test("no layout shift, LCP is not an image, and no long tasks", async ({ page, browserName }) => {
    test.skip(
      browserName !== "chromium",
      "layout-shift, LCP and longtask entries are Chromium APIs",
    );
    await page.setViewportSize(viewports.mobile);
    await page.addInitScript(() => {
      window.__perf = { shift: 0, lcp: [], long: 0 };
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__perf.shift += e.value;
      }).observe({ type: "layout-shift", buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__perf.lcp.push({ time: e.startTime, tag: e.element?.tagName ?? null });
        }
      }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((list) => {
        window.__perf.long += list.getEntries().length;
      }).observe({ type: "longtask", buffered: true });
    });
    await page.goto("/");
    await page.waitForLoadState("load");
    // Scroll to the bottom so every lazy image loads, then back up.
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += innerHeight / 2) {
        scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 50));
      }
      await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
      scrollTo(0, 0);
    });
    await page.waitForTimeout(300);
    const perf = await page.evaluate(() => ({
      ...window.__perf,
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    }));
    expect(perf.shift).toBe(0);
    expect(perf.long).toBe(0);
    const lcp = perf.lcp.at(-1);
    expect(lcp).toBeTruthy();
    // Text or the inline hero, both of which arrive with the HTML. Lighthouse checks its time.
    expect(lcp.tag).not.toBe("IMG");
  });
});

test.describe("keyboard", () => {
  test("Tab reaches every link and button in order, each with a visible, uncovered focus ring", async ({
    page,
    browserName,
  }) => {
    // WebKit on macOS tabs only to form controls unless Option is held, like Safari's default.
    const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
    await page.setViewportSize(viewports.desktop);
    await page.goto("/");
    await expect(page.locator(".hero-cmd .copy-button")).toBeVisible();
    const expected = await page.evaluate(() =>
      [...document.querySelectorAll("a[href], button")]
        .filter((el) => !el.hidden && el.getClientRects().length)
        .map((el) => el.outerHTML.slice(0, 120)),
    );
    const reached = [];
    for (let i = 0; i < expected.length; i++) {
      await page.keyboard.press(tab);
      const focus = await page.evaluate(() => {
        const el = document.activeElement;
        el.scrollIntoView({ block: "center" });
        // A link that wraps has one box per line; check the first line's.
        const r = el.getClientRects()[0];
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          html: el.outerHTML.slice(0, 120),
          outline: getComputedStyle(el).outlineStyle,
          covered: !(top === el || el.contains(top)),
        };
      });
      expect(focus.outline, focus.html).not.toBe("none");
      expect(focus.covered, focus.html).toBe(false);
      reached.push(focus.html);
    }
    expect(reached).toEqual(expected);
    const kinds = expected.join("\n");
    for (const part of [
      'href="#install"',
      "copy-button",
      ".tar.gz",
      "#user-guide",
      "Source on GitHub",
    ]) {
      expect(kinds).toContain(part);
    }
  });
});

test.describe("reflow and text spacing", () => {
  test("at 320 CSS px the page never scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/");
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll).toBeLessThanOrEqual(client);
  });

  for (const [name, css] of [
    ["200% text size", "html { font-size: 200% !important }"],
    [
      "WCAG text spacing",
      "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important } p, li { margin-block-end: 2em !important }",
    ],
  ]) {
    test(`with ${name} nothing is clipped or overlaps`, async ({ page }) => {
      await page.setViewportSize({ width: 412, height: 823 });
      await page.goto("/");
      const problems = await page.evaluate((rules) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(rules);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        const found = [];
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth)
          found.push(`page scrolls sideways: ${root.scrollWidth}`);
        for (const el of document.querySelectorAll(
          "p, li, h1, h2, h3, pre, td, th, figcaption, a, button",
        )) {
          if (el.closest("[hidden]")) continue;
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") {
            found.push(`clipped: ${el.outerHTML.slice(0, 80)}`);
          }
        }
        for (const parent of document.querySelectorAll("main, header, footer, .cmd")) {
          const kids = [...parent.children].filter(
            (k) => k.getClientRects().length && getComputedStyle(k).position === "static",
          );
          for (let i = 1; i < kids.length; i++) {
            const a = kids[i - 1].getBoundingClientRect();
            const b = kids[i].getBoundingClientRect();
            // Overlap means the boxes intersect, beyond rounding.
            const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (across > 0.5 && down > 0.5)
              found.push(`overlap: ${kids[i].outerHTML.slice(0, 80)}`);
          }
        }
        return found;
      }, css);
      expect(problems).toEqual([]);
    });
  }
});

test.describe("frames", () => {
  test("the hero frame is an image named by its title, and storyboard images have alt text", async ({
    page,
  }) => {
    await page.goto("/");
    const hero = page.locator("svg.frame");
    await expect(hero).toHaveAttribute("role", "img");
    const title = await page.locator("svg.frame > title").textContent();
    expect(title.trim().length).toBeGreaterThan(20);
    await expect(hero).toHaveAccessibleName(title);
    for (const alt of await page.locator("img").evaluateAll((imgs) => imgs.map((i) => i.alt))) {
      expect(alt.trim().length).toBeGreaterThan(20);
    }
  });
});

test.describe("copy buttons", () => {
  test("a click copies the command and announces it", async ({ page, context, browserName }) => {
    // Record what the page writes, in every engine. Chromium can also read the clipboard back.
    await page.addInitScript(() => {
      window.__copied = [];
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text) => {
        window.__copied.push(text);
        return write(text);
      };
    });
    const chromium = browserName === "chromium";
    if (chromium) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const messages = watchConsole(page);
    await page.goto("/");
    const manual = 'mkdir -p "$HOME/.local/bin"\ninstall -m 755 wvd "$HOME/.local/bin/wvd"';
    const button = page.getByRole("button", { name: "Copy manual install commands" });
    await button.click();
    await expect(button.locator('xpath=following-sibling::*[@role="status"]')).toHaveText(
      /^Copied/,
    );
    if (chromium) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(manual);
    await page.getByRole("button", { name: "Copy Homebrew install command" }).first().click();
    await expect(page.locator(".hero-cmd [role=status]")).toHaveText(/^Copied/);
    if (chromium) {
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        "brew install ieraasyl/tap/wvd",
      );
    }
    expect(await page.evaluate(() => window.__copied)).toEqual([
      manual,
      "brew install ieraasyl/tap/wvd",
    ]);
    expect(messages).toEqual([]);
  });

  test('every button is named "Copy" plus what it copies', async ({ page }) => {
    await page.goto("/");
    const names = await page
      .getByRole("button")
      .evaluateAll((buttons) => buttons.map((b) => b.textContent.replace(/\s+/g, " ").trim()));
    expect(names).toEqual([
      "Copy Homebrew install command",
      "Copy Homebrew install command",
      "Copy manual install commands",
      "Copy Cargo install command",
    ]);
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("everything but the Copy buttons works", async ({ page, browser }) => {
    await page.goto("/");
    for (const id of ["install"]) await expect(page.locator(`#${id}`)).toBeVisible();
    await expect(page.locator(".copy-button")).toHaveCount(4);
    for (const button of await page.locator(".copy-button").all())
      await expect(button).toBeHidden();
    for (const code of await page.locator("code").all()) {
      await expect(code).toBeVisible();
      expect(await code.evaluate((el) => getComputedStyle(el).userSelect)).toBe("all");
    }
    // Every in-page link has a target.
    for (const href of await page
      .locator('a[href^="#"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute("href")))) {
      await expect(page.locator(href)).toHaveCount(1);
    }
    // Same text as with JavaScript, apart from the buttons and their status bubbles.
    const textOf = (p) =>
      p.evaluate(() => {
        const copy = document.body.cloneNode(true);
        copy.querySelectorAll(".copy").forEach((el) => el.remove());
        return copy.innerText;
      });
    const withJs = await browser.newPage();
    await withJs.goto(page.url());
    expect(await textOf(page)).toBe(await textOf(withJs));
    await withJs.close();
  });

  test("no layout shift without JavaScript", async ({ page }) => {
    await page.goto("/");
    // Layout-shift entries need a script, so compare positions before and after load instead.
    const before = await box(page, ".note");
    await page.waitForLoadState("load");
    await page.mouse.wheel(0, 5000);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, -5000);
    await page.waitForTimeout(300);
    expect(await box(page, ".note")).toEqual(before);
  });
});

test("the page loads and runs with no console errors or warnings", async ({ page }) => {
  const messages = watchConsole(page);
  await page.goto("/");
  await page.waitForLoadState("load");
  await page.mouse.wheel(0, 10000);
  await page.waitForTimeout(500);
  expect(messages).toEqual([]);
});
