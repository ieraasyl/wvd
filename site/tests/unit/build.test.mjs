// Checks on the built files in dist/, before anything is served.
import { describe, expect, test } from "vite-plus/test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlib } from "node:zlib";
import { HtmlValidate } from "html-validate";
import { dist, site, read, readDist, parseHeaders, expectedHeaders, pngSize } from "../helpers.mjs";

const pages = ["index.html", "404.html"];
const inline = (html, tag) =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const cspHash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const csp = () =>
  expectedHeaders(parseHeaders(readDist("_headers")), "/").get("content-security-policy");

describe("CSP", () => {
  for (const page of pages) {
    test(`${page} has one inline style and one inline module script, both hashed`, () => {
      const html = readDist(page);
      const styles = inline(html, "style");
      const scripts = inline(html, "script");
      expect(styles).toHaveLength(1);
      expect(scripts).toHaveLength(1);
      expect(html).toMatch(/<script type="module">/);
      const policy = csp();
      expect(policy).toContain(`style-src ${cspHash(styles[0])}`);
      expect(policy).toContain(`script-src ${cspHash(scripts[0])}`);
      expect(html).not.toMatch(/<script\b[^>]*\bsrc=/);
      expect(html).not.toMatch(/<link\b[^>]*rel="?stylesheet/i);
    });

    test(`${page} has no style attributes, event handlers or javascript: URLs`, () => {
      const html = readDist(page);
      expect(html).not.toMatch(/\sstyle\s*=/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/javascript:/i);
    });
  }

  test("both pages inline the same CSS and script, so one pair of hashes covers them", () => {
    const [index, notFound] = pages.map(readDist);
    expect(inline(notFound, "style")).toEqual(inline(index, "style"));
    expect(inline(notFound, "script")).toEqual(inline(index, "script"));
  });

  test("inlining left no CSS or JS files in /assets/", () => {
    const files = readdirSync(join(dist, "assets"));
    expect(files.filter((n) => /\.(css|js)$/.test(n))).toEqual([]);
    // A dark and a light file for each storyboard frame. The hero is inline.
    const svgs = files.filter((n) => n.endsWith(".svg"));
    for (const name of ["search", "extras", "play-next"]) {
      expect(
        svgs.filter((n) => new RegExp(`^${name}-light-`).test(n)),
        name,
      ).toHaveLength(1);
      expect(
        svgs.filter((n) => new RegExp(`^${name}-(?!light-)`).test(n)),
        name,
      ).toHaveLength(1);
    }
    expect(svgs).toHaveLength(6);
  });

  test("no page has a data: URL, which img-src 'self' would block", () => {
    for (const page of pages) expect(readDist(page), page).not.toMatch(/data:/);
  });

  test("the storyboard SVGs have no style attributes or scripts", () => {
    for (const name of readdirSync(join(dist, "assets")).filter((n) => n.endsWith(".svg"))) {
      const svg = read(join(dist, "assets", name));
      expect(svg, name).not.toMatch(/\sstyle\s*=|<script|<style/i);
    }
  });

  test("the policy has no unsafe or broad sources", () => {
    const policy = csp();
    for (const word of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "https:", "data:"]) {
      expect(policy).not.toContain(word);
    }
    expect(policy).not.toMatch(/(^|\s)\*(\s|;|$)/);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("require-trusted-types-for 'script'");
  });
});

describe("size budgets", () => {
  test("the document is at most 14 KB with brotli", () => {
    const html = readFileSync(join(dist, "index.html"));
    const size = brotliCompressSync(html, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }).length;
    expect(size).toBeLessThanOrEqual(14 * 1024);
  });

  test("nothing blocks rendering and no fonts load", () => {
    const html = readDist("index.html");
    expect(html).not.toMatch(/<link\b[^>]*rel="?stylesheet/i);
    expect(html).not.toMatch(/<script\b(?![^>]*type="module")[^>]*>/i);
    expect(html).not.toMatch(/@font-face/i);
  });

  test("the hero frame is inline, and every image has width and height", () => {
    const html = readDist("index.html");
    const hero = html.match(/<svg class="frame"[^>]*>/)?.[0];
    expect(hero).toMatch(/\swidth="904" height="548" viewBox="0 0 904 548"/);
    expect(hero).toMatch(/\srole="img" aria-labelledby="hero-title"/);
    const images = html.match(/<img\b[^>]*>/g) ?? [];
    expect(images).toHaveLength(3);
    // Each storyboard image has a dark file for visitors whose system is dark.
    const sources = html.match(/<source\b[^>]*>/g) ?? [];
    expect(sources).toHaveLength(3);
    for (const source of sources) {
      expect(source).toMatch(/\ssrcset="\/assets\/[^"]+\.svg"/);
      expect(source).toMatch(/\smedia="\(prefers-color-scheme: dark\)"/);
    }
    for (const img of images) {
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
      // All three are storyboard frames, which the layout keeps below the first screen.
      expect(img).toMatch(/\sloading="lazy"/);
    }
  });
});

describe("privacy", () => {
  test("nothing is loaded from another origin", () => {
    for (const page of pages) {
      const html = readDist(page);
      expect(html, page).not.toMatch(/\s(src|srcset|poster)="(https?:)?\/\//i);
      expect(html, page).not.toMatch(/url\(\s*['"]?(https?:)?\/\//i);
      expect(html, page).not.toMatch(/<link\b[^>]*rel="?(preconnect|dns-prefetch|preload)/i);
    }
  });

  test("absolute URLs are links, or share URLs on the site origin", () => {
    const html = readDist("index.html");
    const origin = new URL(html.match(/<link rel="canonical" href="([^"]+)"/)[1]).origin;
    // The inline frame's xmlns is a namespace name, not a URL that loads.
    const markup = html.replace(/<svg[\s\S]*?<\/svg\s*>/g, "");
    for (const [tag, name] of markup.matchAll(/<([a-z]+)\b[^>]*>/g)) {
      for (const [, url] of tag.matchAll(/="(https?:\/\/[^"]+)"/g)) {
        if (name === "a") continue;
        expect(new URL(url).origin, tag).toBe(origin);
      }
    }
  });

  test("the Worker keeps request logs off", () => {
    const config = JSON.parse(
      read(join(site, "wrangler.jsonc"))
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/,(\s*[}\]])/g, "$1"),
    );
    expect(config.observability).toEqual({ enabled: false });
    expect(config.preview_urls).toBe(false);
    expect(config.assets.not_found_handling).toBe("404-page");
    expect(config.main).toBeUndefined();
  });
});

describe("sharing", () => {
  const tags = [
    'property="og:title"',
    'property="og:type"',
    'property="og:url"',
    'property="og:image"',
    'property="og:image:width"',
    'property="og:image:height"',
    'property="og:image:type"',
    'property="og:image:alt"',
    'property="og:description"',
    'name="twitter:card"',
    'name="description"',
    'rel="canonical"',
    "<title",
  ];

  test("every share tag is in the first 4 KB", () => {
    const head = readFileSync(join(dist, "index.html")).subarray(0, 4096).toString("utf8");
    for (const tag of tags) expect(head, tag).toContain(tag);
    expect(head).toMatch(/<meta name="twitter:card" content="summary_large_image"\s*\/?>/);
  });

  test("share URLs are absolute on SITE_ORIGIN", () => {
    const html = readDist("index.html");
    const url = (pattern) => html.match(pattern)[1];
    const urls = [
      url(/<link rel="canonical" href="([^"]+)"/),
      url(/property="og:url" content="([^"]+)"/),
      url(/property="og:image" content="([^"]+)"/),
    ];
    const origin = process.env.SITE_ORIGIN ?? new URL(urls[0]).origin;
    expect(origin).toMatch(/^https:\/\//);
    for (const u of urls) expect(new URL(u).origin).toBe(origin);
  });

  test("the preview image is a 1200x630 PNG of at most 300 KB", () => {
    const html = readDist("index.html");
    const path = new URL(html.match(/property="og:image" content="([^"]+)"/)[1]).pathname;
    const png = readFileSync(join(dist, path));
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
    expect(png.length).toBeLessThanOrEqual(300 * 1024);
  });

  test("the favicon also exists as a touch icon and an .ico, for what takes no SVG", () => {
    for (const page of pages) {
      expect(readDist(page)).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png"');
    }
    expect(pngSize(readFileSync(join(dist, "apple-touch-icon.png")))).toEqual({
      width: 180,
      height: 180,
    });
    // One PNG image in an .ico container.
    const ico = readFileSync(join(dist, "favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 1]);
    expect(pngSize(ico.subarray(ico.readUInt32LE(18)))).toEqual({ width: 32, height: 32 });
  });
});

test("the HTML is valid", async () => {
  const validator = new HtmlValidate({
    extends: ["html-validate:recommended", "html-validate:a11y"],
    // Match the formatter: <!doctype html>, <meta />, and titles wrapped onto their own
    // line, whose whitespace long-title would count. The title length is checked below.
    rules: {
      "doctype-style": ["error", { style: "lowercase" }],
      "void-style": ["error", { style: "selfclose" }],
      "long-title": "off",
    },
  });
  for (const page of pages) {
    const report = await validator.validateString(readDist(page), page);
    const messages = report.results.flatMap((r) =>
      r.messages.map((m) => `${m.line}:${m.column} ${m.ruleId} ${m.message}`),
    );
    expect(messages, page).toEqual([]);
  }
});

test("the title, as browsers show it, is at most 70 characters", () => {
  for (const page of pages) {
    const title = readDist(page)
      .match(/<title>([\s\S]*?)<\/title>/)[1]
      .replace(/\s+/g, " ")
      .trim();
    expect(title.length, title).toBeLessThanOrEqual(70);
  }
});
