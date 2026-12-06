// What the server actually sends: headers, CSP enforcement, privacy, byte-for-byte
// integrity, the preview image and the 404 page.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dist, siteUrl, readDist, parseHeaders, expectedHeaders, pngSize } from "../helpers.mjs";

const rules = parseHeaders(readDist("_headers"));
const html = readDist("index.html");
const ogPath = new URL(html.match(/property="og:image" content="([^"]+)"/)[1]).pathname;
const storyboardPath = html.match(/<img[^>]+src="(\/assets\/[^"]+\.svg)"/)[1];

test.describe("headers", () => {
  const checked = [
    "content-security-policy",
    "strict-transport-security",
    "x-content-type-options",
    "referrer-policy",
    "permissions-policy",
    "cross-origin-opener-policy",
    "cross-origin-resource-policy",
    "x-frame-options",
    "cache-control",
  ];
  for (const path of ["/", "/404-test", storyboardPath, ogPath]) {
    test(`${path} has the headers _headers declares`, async ({ request }) => {
      const response = await request.get(path);
      const headers = response.headers();
      const expected = expectedHeaders(rules, path);
      for (const name of checked) {
        if (expected.has(name)) expect(headers[name], name).toBe(expected.get(name));
      }
      expect(headers["set-cookie"]).toBeUndefined();
    });
  }

  test("pages revalidate and fingerprinted files are immutable", async ({ request }) => {
    expect((await request.get("/")).headers()["cache-control"]).toMatch(/max-age=0|no-cache/);
    expect((await request.get(storyboardPath)).headers()["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
  });
});

test.describe("CSP enforcement", () => {
  test("an extra inline script and style attribute are both blocked", async ({ page }) => {
    const violations = [];
    page.on("console", (m) => {
      if (m.type() === "error" && /Content Security Policy/.test(m.text()))
        violations.push(m.text());
    });
    // Serve the real response, headers included, with an injected script and style attribute.
    await page.route("**/", async (route) => {
      const response = await route.fetch();
      const body = (await response.text())
        .replace("<h1>", '<h1 style="color: red">')
        .replace("</body>", "<script>window.__injected = true</script></body>");
      await route.fulfill({ response, body });
    });
    await page.goto("/");
    expect(await page.evaluate(() => window.__injected)).toBeUndefined();
    const color = await page.locator("h1").evaluate((h) => getComputedStyle(h).color);
    expect(color).not.toBe("rgb(255, 0, 0)");
    expect(violations.length).toBeGreaterThanOrEqual(2);
  });
});

test.describe("privacy", () => {
  test("every request stays on the origin, and nothing is stored", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const origin = new URL(siteUrl).origin;
    const requests = [];
    const setCookie = [];
    page.on("request", (r) => requests.push(r.url()));
    page.on("response", async (r) => {
      if ((await r.allHeaders())["set-cookie"]) setCookie.push(r.url());
    });
    await page.goto("/");
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += innerHeight / 2) {
        scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 50));
      }
    });
    for (const button of await page.locator(".copy-button").all()) await button.click();
    await page.goto("/404-test");
    for (const url of requests) expect(new URL(url).origin, url).toBe(origin);
    expect(setCookie).toEqual([]);
    expect(await context.cookies()).toEqual([]);
    await page.goto("/");
    const stored = await page.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      idb: (await indexedDB.databases()).length,
      workers: ((await navigator.serviceWorker?.getRegistrations?.()) ?? []).length,
    }));
    expect(stored).toEqual({ local: 0, session: 0, idb: 0, workers: 0 });
  });
});

test.describe("integrity", () => {
  test("the HTML served at / is byte for byte the built HTML", async () => {
    const served = await fetch(`${siteUrl}/`).then((r) => r.text());
    expect(served).toBe(readFileSync(join(dist, "index.html"), "utf8"));
  });
});

test.describe("sharing", () => {
  test("the preview image is served as a 1200x630 PNG anyone may embed", async ({ request }) => {
    const response = await request.get(ogPath);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/png");
    expect(response.headers()["cross-origin-resource-policy"]).toBe("cross-origin");
    const body = await response.body();
    expect(pngSize(body)).toEqual({ width: 1200, height: 630 });
    expect(body.length).toBeLessThanOrEqual(300 * 1024);
  });
});

test.describe("other files", () => {
  test("unknown paths get the 404 page with a 404 status", async ({ request }) => {
    for (const path of ["/404-test", "/llms.txt", "/.well-known/ard.json"]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(404);
      expect(await response.text()).toContain("Page not found");
    }
  });

  test("robots.txt allows crawling and names the sitemap", async ({ request }) => {
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toMatch(/^User-agent: \*\nAllow: \//);
    const origin = new URL(html.match(/<link rel="canonical" href="([^"]+)"/)[1]).origin;
    expect(robots).toContain(`Sitemap: ${origin}/sitemap.xml`);
    expect((await request.get("/sitemap.xml")).status()).toBe(200);
  });

  test("release.json and the favicon files are served", async ({ request }) => {
    const release = await (await request.get("/release.json")).json();
    expect(release).toEqual(JSON.parse(readDist("release.json")));
    expect((await request.get("/favicon.svg")).headers()["content-type"]).toMatch(
      /^image\/svg\+xml/,
    );
    expect((await request.get("/apple-touch-icon.png")).headers()["content-type"]).toBe(
      "image/png",
    );
    expect((await request.get("/favicon.ico")).status()).toBe(200);
  });
});
