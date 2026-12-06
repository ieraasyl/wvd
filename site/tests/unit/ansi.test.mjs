// The ANSI to SVG conversion of captured frames: the styles wvd draws with, which are bold,
// italic, reverse video, and heavy borders on the terminal's default colors.
import { describe, expect, test } from "vite-plus/test";
import { frameToSvg, parseAnsi } from "../../scripts/prebuild.mjs";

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
});

describe("frameToSvg", () => {
  const svg = (ansi) => frameToSvg(ansi, { columns: 8, rows: 1, name: "test" });

  test("draws reverse video as default colors swapped", () => {
    const out = svg("\x1b[7mpicked\x1b[0m");
    expect(out).toContain('<rect x="12" y="12" width="60" height="20" fill="#c9d1d9"/>');
    expect(out).toContain('<g fill="#0d1117">');
  });

  test("draws italic text and heavy borders", () => {
    const out = svg("┏━┓\x1b[3mnote\x1b[0m");
    expect(out).toContain('font-style="italic"');
    expect(out).toMatch(/<path d="[^"]+" stroke="#c9d1d9" stroke-width="2"\/>/);
  });
});
