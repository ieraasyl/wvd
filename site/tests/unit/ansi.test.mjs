// The ANSI to SVG conversion of captured frames: the styles wvd draws with, which are bold,
// italic, reverse video, and heavy borders on the terminal's default colors, in a Terminal window.
import { describe, expect, test } from "vite-plus/test";
import { PALETTES, TITLE_BAR, frameToSvg, parseAnsi } from "../../scripts/prebuild.mjs";

describe("parseAnsi", () => {
  test("tracks italic and reverse video until they are turned off or reset", () => {
    const [cells] = parseAnsi("\x1b[3ma\x1b[7mb\x1b[23mc\x1b[27md\x1b[3;7me\x1b[0mf", 6, 1);
    expect(cells.map(({ italic, reverse }) => [italic, reverse])).toEqual([
      [true, false],
      [true, true],
      [false, true],
      [false, false],
      [true, true],
      [false, false],
    ]);
  });

  test("accepts resets to the default colors and rejects any color", () => {
    expect(() => parseAnsi("\x1b[39;49ma", 1, 1)).not.toThrow();
    for (const sgr of ["36", "92", "41", "104", "38;5;6", "48;2;0;0;0"]) {
      expect(() => parseAnsi(`\x1b[${sgr}ma`, 1, 1), sgr).toThrow(/wvd sets no colors/);
    }
  });
});

describe("frameToSvg", () => {
  const svg = (ansi, palette) => frameToSvg(ansi, { columns: 8, rows: 1, name: "test", palette });

  test("draws reverse video as the text and background colors swapped, in either palette", () => {
    for (const palette of Object.values(PALETTES)) {
      const { fg, bg } = palette;
      const out = svg("\x1b[7mpicked\x1b[0m", palette);
      expect(out).toContain(`<rect class="fill-fg" fill="${fg}" x="12" y="12" width="60"`);
      expect(out).toContain(`<g class="fill-bg" fill="${bg}">`);
    }
  });

  test("draws bold text in the profile's bold color, and reversed bold on it", () => {
    const { fg, bold, bg } = PALETTES.light;
    const out = svg("\x1b[1mwvd\x1b[7mtab\x1b[0mok", PALETTES.light);
    expect(out).toContain(`<g class="fill-bold" fill="${bold}" font-weight="bold">`);
    expect(out).toContain(`<rect class="fill-bold" fill="${bold}" x="42" y="12" width="30"`);
    expect(out).toContain(`<g class="fill-bg" fill="${bg}" font-weight="bold">`);
    expect(out).toContain(`<g class="fill-fg" fill="${fg}">`);
  });

  test("draws a macOS Terminal window around the screen, in either palette", () => {
    for (const palette of Object.values(PALETTES)) {
      const out = svg("wvd", palette);
      expect(out).toContain(`width="104" height="${TITLE_BAR + 44}"`);
      expect(out).toContain(`<path class="fill-bar" fill="${palette.bar}" d="M0 ${TITLE_BAR}V`);
      expect(out).toContain(`<text class="fill-title" fill="${palette.title}"`);
      expect(out).toContain(`class="stroke-rule" stroke="${palette.rule}"`);
      expect(out).toContain(`class="stroke-edge" stroke="${palette.edge}" fill="none"`);
      for (const role of ["close", "minimize", "zoom"]) {
        expect(out).toContain(`<circle class="fill-${role}" fill="${palette[role]}"`);
      }
      expect(out).toContain(`<g transform="translate(0 ${TITLE_BAR})">`);
    }
  });

  test("draws italic text and heavy borders, with classes the page can recolor", () => {
    const out = svg("┏━┓\x1b[3mnote\x1b[0m");
    expect(out).toContain(`<rect class="fill-bg" fill="${PALETTES.dark.bg}" width=`);
    expect(out).toContain('font-style="italic"');
    expect(out).toMatch(
      new RegExp(`<path class="stroke-fg" stroke="${PALETTES.dark.fg}" stroke-width="2" d="`),
    );
  });
});
