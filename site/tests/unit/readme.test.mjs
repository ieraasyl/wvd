// Checks the README's screenshots, which scripts/readme-images.mjs writes from the live page.
import { describe, expect, test } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PALETTES } from "../../scripts/prebuild.mjs";
import { OUT, heroSvg, recolor } from "../../scripts/readme-images.mjs";

const image = (scheme) => readFileSync(join(OUT, `wvd-${scheme}.svg`), "utf8");

describe("README screenshots", () => {
  test("the light screenshot is the dark one in the light palette", () => {
    expect(image("light")).toBe(recolor(image("dark"), PALETTES.light));
    expect(image("dark")).toBe(recolor(image("dark"), PALETTES.dark));
  });

  test("the README shows both, chosen by the reader's color scheme", () => {
    const readme = readFileSync(join(OUT, "..", "..", "README.md"), "utf8");
    expect(readme).toContain('srcset=".github/readme/wvd-dark.svg"');
    expect(readme).toContain('src=".github/readme/wvd-light.svg"');
  });

  test("heroSvg takes the inline frame out of the page", () => {
    const html = `<figure class="hero-frame">\n  <svg class="frame" width="1"><rect class="fill-bg" fill="#212733"/></svg>`;
    expect(heroSvg(html)).toBe('<svg width="1"><rect class="fill-bg" fill="#212733"/></svg>\n');
    expect(() => heroSvg("<figure></figure>")).toThrow(/no inline SVG/);
  });

  test("recolor refuses colors it can't map", () => {
    expect(() => recolor('<rect fill="#212733"/>', PALETTES.light)).toThrow(/no fill-ROLE/);
    expect(() => recolor('<rect class="fill-glow" fill="#212733"/>', PALETTES.light)).toThrow(
      /no glow color/,
    );
  });
});
