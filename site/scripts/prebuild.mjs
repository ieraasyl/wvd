// The page-specific half of the build, run before `vp build`:
//
// 1. Convert the captured frames (demo/frames/*.ans, from demo/capture.sh) from ANSI to SVG
//    files in frames/, which the HTML references and Vite fingerprints into /assets/.
// 2. Render the 1200x630 share image with Playwright's Chromium as public/og.<hash>.png.
// 3. Write the release data: VITE_* variables in .env.local for the HTML placeholders, and
//    public/release.json, public/sitemap.xml and public/robots.txt.
//
// Environment:
//   SITE_ORIGIN  https:// origin the site is served from, for canonical and og: URLs
//   RELEASE_TAG  the release the page describes, such as v1.2.3
//   FRAMES_DIR   captured frames (default: demo/frames)
//   GITHUB_RUN_ID  set by GitHub Actions; written to release.json as "run", so the weekly
//                check can find the build production serves
//
// Usage: SITE_ORIGIN=https://... RELEASE_TAG=v1.2.3 pnpm build

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------------------
// ANSI to SVG
//
// tmux capture-pane -e prints the finished screen: one line per row, with SGR codes for
// colors, bold, italic, and reverse video. Each frame becomes an SVG on a fixed cell grid, so it lines up with any
// monospace font.

// A fixed dark terminal palette. wvd itself sets no colors and leaves them to the terminal,
// so its frames use only the defaults, but the 16 ANSI colors stay supported. Each color has
// a foreground and a background value, so both can meet the contrast minimum. Reverse video
// swaps the foreground and background. Every pair that appears is checked below.
const PALETTE = {
  defaultFg: "#c9d1d9",
  defaultBg: "#0d1117",
  fg: [
    "#6e7681",
    "#ff7b72",
    "#3fb950",
    "#d29922",
    "#58a6ff",
    "#bc8cff",
    "#39c5cf",
    "#b1bac4",
    "#8b949e",
    "#ffa198",
    "#56d364",
    "#e3b341",
    "#79c0ff",
    "#d2a8ff",
    "#56d4dd",
    "#f0f6fc",
  ],
  bg: [
    "#010409",
    "#5d0f12",
    "#033a16",
    "#4b2900",
    "#0c2d6b",
    "#3c1e70",
    "#0b3b40",
    "#6e7681",
    "#30363d",
    "#78191b",
    "#04260f",
    "#693e00",
    "#051d4d",
    "#271052",
    "#05343a",
    "#b1bac4",
  ],
};

const FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace";
const CELL_WIDTH = 10;
const CELL_HEIGHT = 20;
const FONT_SIZE = 16;
// Alphabetic baseline within a cell, for a font whose ascent is about 0.8em.
const BASELINE = 15;
const PADDING = 12;
const MIN_CONTRAST = 4.5;

// Which edges of its cell each box-drawing character connects to: up, right, down, left.
const BOX = {
  "━": "rl",
  "┃": "ud",
  "┏": "rd",
  "┓": "dl",
  "┗": "ur",
  "┛": "ul",
  "─": "rl",
  "│": "ud",
  "┌": "rd",
  "┐": "dl",
  "└": "ur",
  "┘": "ul",
  "├": "urd",
  "┤": "udl",
  "┬": "rdl",
  "┴": "url",
  "┼": "urdl",
};
// Heavy box-drawing characters, which wvd uses for the focused pane, get a thicker stroke.
const HEAVY = new Set("━┃┏┓┗┛");
const PLAIN = { fg: null, bg: null, bold: false, italic: false, reverse: false };

/**
 * Parse a tmux capture into rows of cells: { ch, fg, bg, bold, italic, reverse }, with null
 * for default colors.
 */
export function parseAnsi(text, columns, rows) {
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines.length !== rows) throw new Error(`expected ${rows} rows, found ${lines.length}`);
  // tmux only prints a code when the style changes, so a style carries over to later rows.
  let style = { ...PLAIN };
  return lines.map((line, row) => {
    const cells = [];
    // ANSI escape sequences start with ESC, so matching it is the point.
    // oxlint-disable-next-line no-control-regex
    const pattern = /\x1b\[([0-9;:]*)m|([^\x1b])|(\x1b)/gsu;
    for (const [, sgr, ch, stray] of line.matchAll(pattern)) {
      if (stray) throw new Error(`row ${row + 1}: unsupported escape sequence`);
      if (sgr !== undefined) {
        style = applySgr(style, sgr, row);
      } else {
        if (ch < " ") throw new Error(`row ${row + 1}: control character ${JSON.stringify(ch)}`);
        cells.push({ ch, ...style });
      }
    }
    if (cells.length > columns) {
      throw new Error(`row ${row + 1} has ${cells.length} cells, more than ${columns}`);
    }
    while (cells.length < columns) cells.push({ ch: " ", ...PLAIN });
    return cells;
  });
}

function applySgr(style, sgr, row) {
  const next = { ...style };
  const codes = sgr === "" ? [0] : sgr.split(/[;:]/).map(Number);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 0) Object.assign(next, PLAIN);
    else if (code === 1) next.bold = true;
    else if (code === 22) next.bold = false;
    else if (code === 3) next.italic = true;
    else if (code === 23) next.italic = false;
    else if (code === 7) next.reverse = true;
    else if (code === 27) next.reverse = false;
    else if (code >= 30 && code <= 37) next.fg = code - 30;
    else if (code >= 90 && code <= 97) next.fg = code - 90 + 8;
    else if (code === 39) next.fg = null;
    else if (code >= 40 && code <= 47) next.bg = code - 40;
    else if (code >= 100 && code <= 107) next.bg = code - 100 + 8;
    else if (code === 49) next.bg = null;
    else if ((code === 38 || code === 48) && codes[i + 1] === 5 && codes[i + 2] < 16) {
      next[code === 38 ? "fg" : "bg"] = codes[i + 2];
      i += 2;
    } else {
      throw new Error(`row ${row + 1}: unsupported SGR ${JSON.stringify(sgr)}`);
    }
  }
  return next;
}

const ownFg = (cell) => (cell.fg === null ? PALETTE.defaultFg : PALETTE.fg[cell.fg]);
const ownBg = (cell) => (cell.bg === null ? PALETTE.defaultBg : PALETTE.bg[cell.bg]);
const fgColor = (cell) => (cell.reverse ? ownBg(cell) : ownFg(cell));
const bgColor = (cell) => (cell.reverse ? ownFg(cell) : ownBg(cell));

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const escapeXml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Render parsed cells as SVG. Colors are presentation attributes, never style attributes,
 * so the SVG works under a CSP without 'unsafe-hashes'.
 *
 * Returns the SVG text and every foreground and background color pair it draws.
 */
export function renderSvg(grid) {
  const rows = grid.length;
  const columns = grid[0].length;
  const width = columns * CELL_WIDTH + 2 * PADDING;
  const height = rows * CELL_HEIGHT + 2 * PADDING;
  const x = (column) => PADDING + column * CELL_WIDTH;
  const y = (row) => PADDING + row * CELL_HEIGHT;
  const pairs = new Map();
  const pair = (fg, bg, what) => pairs.set(`${fg} ${bg}`, { fg, bg, what });

  // Backgrounds: one rect per run of cells with the same non-default background.
  const rects = [];
  for (let row = 0; row < rows; row++) {
    for (let start = 0; start < columns;) {
      let end = start + 1;
      const color = bgColor(grid[row][start]);
      while (end < columns && bgColor(grid[row][end]) === color) end++;
      if (color !== PALETTE.defaultBg) {
        rects.push(
          `<rect x="${x(start)}" y="${y(row)}" width="${(end - start) * CELL_WIDTH}" height="${CELL_HEIGHT}" fill="${color}"/>`,
        );
      }
      start = end;
    }
  }

  // Box drawing: half-cell segments from each cell's center to the edges it connects,
  // merged into lines per color, the way terminal emulators draw borders.
  const horizontal = new Map(); // "color heavy" -> row -> [[x1, x2]]
  const vertical = new Map(); // "color heavy" -> column -> [[y1, y2]]
  const add = (map, color, key, a, b) => {
    if (!map.has(color)) map.set(color, new Map());
    const lines = map.get(color);
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push([a, b]);
  };
  // Text runs: cells with the same style, split at gaps of two or more spaces, so spacing
  // never depends on how SVG collapses whitespace.
  const texts = new Map(); // "fill bold italic" -> [svg]
  for (let row = 0; row < rows; row++) {
    let run = [];
    const flush = () => {
      const text = run.map((c) => c.ch).join("");
      const trimmed = text.trimEnd();
      const lead = trimmed.length - trimmed.trimStart().length;
      const body = trimmed.slice(lead);
      if (body) {
        const first = run[lead];
        const fill = fgColor(first);
        const key = `${fill} ${first.bold} ${first.italic}`;
        if (!texts.has(key)) texts.set(key, []);
        const length = Array.from(body).length * CELL_WIDTH;
        texts
          .get(key)
          .push(
            `<text x="${x(first.column)}" y="${y(row) + BASELINE}" textLength="${length}">${escapeXml(body)}</text>`,
          );
        for (const cell of run.slice(lead, lead + Array.from(body).length)) {
          pair(fill, bgColor(cell), `text in row ${row + 1}`);
        }
      }
      run = [];
    };
    for (let column = 0; column < columns; column++) {
      const cell = { ...grid[row][column], column };
      const box = BOX[cell.ch];
      if (box) {
        flush();
        const color = fgColor(cell);
        pair(color, bgColor(cell), `border in row ${row + 1}`);
        const stroke = `${color} ${HEAVY.has(cell.ch)}`;
        const cx = x(column) + CELL_WIDTH / 2;
        const cy = y(row) + CELL_HEIGHT / 2;
        if (box.includes("l")) add(horizontal, stroke, cy, x(column), cx);
        if (box.includes("r")) add(horizontal, stroke, cy, cx, x(column + 1));
        if (box.includes("u")) add(vertical, stroke, cx, y(row), cy);
        if (box.includes("d")) add(vertical, stroke, cx, cy, y(row + 1));
        continue;
      }
      const previous = run[run.length - 1];
      const sameStyle =
        previous &&
        previous.fg === cell.fg &&
        previous.bg === cell.bg &&
        previous.bold === cell.bold &&
        previous.italic === cell.italic &&
        previous.reverse === cell.reverse;
      const gap = cell.ch === " " && previous?.ch === " " && run.at(-2)?.ch !== " ";
      if (!sameStyle) flush();
      run.push(cell);
      if (gap) flush();
    }
    flush();
  }

  const paths = [];
  const segments = (lines, draw) => {
    const parts = [];
    for (const [key, spans] of lines) {
      spans.sort((a, b) => a[0] - b[0]);
      let [start, end] = spans[0];
      for (const [a, b] of spans.slice(1)) {
        if (a <= end) end = Math.max(end, b);
        else {
          parts.push(draw(key, start, end));
          [start, end] = [a, b];
        }
      }
      parts.push(draw(key, start, end));
    }
    return parts;
  };
  for (const stroke of new Set([...horizontal.keys(), ...vertical.keys()])) {
    const d = [
      ...segments(horizontal.get(stroke) ?? new Map(), (cy, a, b) => `M${a} ${cy}H${b}`),
      ...segments(vertical.get(stroke) ?? new Map(), (cx, a, b) => `M${cx} ${a}V${b}`),
    ].join("");
    const [color, heavy] = stroke.split(" ");
    paths.push(`<path d="${d}" stroke="${color}"${heavy === "true" ? ' stroke-width="2"' : ""}/>`);
  }

  const textGroups = [...texts].map(([key, items]) => {
    const [fill, bold, italic] = key.split(" ");
    const weight = bold === "true" ? ' font-weight="bold"' : "";
    const slant = italic === "true" ? ' font-style="italic"' : "";
    return `<g fill="${fill}"${weight}${slant}>${items.join("")}</g>`;
  });

  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      `<rect width="${width}" height="${height}" rx="6" fill="${PALETTE.defaultBg}"/>` +
      `<g shape-rendering="crispEdges">${rects.join("")}</g>` +
      `<g fill="none" stroke-width="1" shape-rendering="crispEdges">${paths.join("")}</g>` +
      `<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">${textGroups.join("")}</g>` +
      `</svg>`,
    pairs: [...pairs.values()],
  };
}

/** Render one capture, failing if any color pair is under the minimum contrast. */
export function frameToSvg(ansi, { columns, rows, name }) {
  const { svg, pairs } = renderSvg(parseAnsi(ansi, columns, rows));
  const low = pairs
    .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
    .filter((p) => p.ratio < MIN_CONTRAST);
  if (low.length) {
    const list = low.map((p) => `${p.fg} on ${p.bg} (${p.ratio.toFixed(2)}:1, ${p.what})`);
    throw new Error(`${name}: contrast under ${MIN_CONTRAST}:1: ${list.join("; ")}`);
  }
  return svg;
}

// ---------------------------------------------------------------------------------------

const OG_BUDGET = 300 * 1024;
const PLATFORMS = ["macos-arm64", "macos-x86_64", "linux-arm64", "linux-x86_64"];
const FRAMES = ["hero", "search", "extras", "play-next"];

function settings() {
  const origin = (process.env.SITE_ORIGIN ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s]+$/.test(origin)) {
    throw new Error("SITE_ORIGIN must be set to an https:// origin, such as https://example.com");
  }
  const tag = process.env.RELEASE_TAG ?? "";
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) {
    throw new Error("RELEASE_TAG must be set to a release tag such as v1.2.3");
  }
  const frames = resolve(process.env.FRAMES_DIR ?? join(site, "demo", "frames"));
  const run = process.env.GITHUB_RUN_ID;
  if (run !== undefined && !/^[0-9]+$/.test(run)) throw new Error("GITHUB_RUN_ID is not a number");
  return { origin, tag, frames, run: run === undefined ? undefined : Number(run) };
}

/** The 1200x630 share image: wordmark, headline and the hero frame, screenshotted in
 * Chromium. No version number, since platforms cache the image. */
async function ogImage(heroSvg) {
  const frameWidth = Number(heroSvg.match(/width="(\d+)"/)[1]);
  const frameHeight = Number(heroSvg.match(/height="(\d+)"/)[1]);
  const height = 440;
  const width = Math.round((height * frameWidth) / frameHeight);
  const left = (1200 - width) / 2;
  const frame = heroSvg.replace(
    /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="\d+" height="\d+"/,
    `<svg x="${left}" y="150" width="${width}" height="${height}"`,
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">` +
    `<rect width="1200" height="630" fill="#010409"/>` +
    `<g font-family="${FONT_FAMILY}" font-weight="bold">` +
    `<text x="${left}" y="105" font-size="56" fill="${PALETTE.fg[6]}">wvd</text>` +
    `<text x="${left + 150}" y="105" font-size="42" fill="${PALETTE.fg[15]}">Pick up where you left off.</text>` +
    `</g>${frame}</svg>`;
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:#010409">${svg}</body></html>`,
    );
    const png = await page.screenshot({ type: "png" });
    if (png.length > OG_BUDGET) {
      throw new Error(`og.png is ${png.length} bytes, over the ${OG_BUDGET} byte budget`);
    }
    return png;
  } finally {
    await browser.close();
  }
}

async function main() {
  const { origin, tag, frames: framesDir, run } = settings();
  const demo = JSON.parse(readFileSync(join(site, "demo", "frames.json"), "utf8"));
  const { columns, rows } = demo;
  for (const name of FRAMES) {
    if (!demo.frames.some((f) => f.name === name))
      throw new Error(`frames.json has no ${name} frame`);
  }

  // The CSS gives frames their aspect ratio, so the layout is reserved before they load.
  const ratio = `aspect-ratio: ${columns * CELL_WIDTH + 2 * PADDING} / ${rows * CELL_HEIGHT + 2 * PADDING}`;
  if (!readFileSync(join(site, "styles.css"), "utf8").includes(ratio)) {
    throw new Error(`styles.css must give frames ${ratio}`);
  }

  const out = join(site, "frames");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  const svgs = {};
  for (const name of FRAMES) {
    const ansi = readFileSync(join(framesDir, `${name}.ans`), "utf8");
    svgs[name] = frameToSvg(ansi, { columns, rows, name });
    writeFileSync(join(out, `${name}.svg`), svgs[name]);
  }

  const publicDir = join(site, "public");
  for (const name of readdirSync(publicDir)) {
    if (/^og\.[0-9a-f]+\.png$/.test(name)) rmSync(join(publicDir, name));
  }
  const png = await ogImage(svgs.hero);
  const ogName = `og.${createHash("sha256").update(png).digest("hex").slice(0, 10)}.png`;
  writeFileSync(join(publicDir, ogName), png);

  const downloadBase = `https://github.com/ieraasyl/wvd/releases/download/${tag}`;
  const env = {
    VITE_SITE_ORIGIN: origin,
    VITE_VERSION: tag,
    VITE_DOWNLOAD_BASE: downloadBase,
    VITE_OG_IMAGE: `/${ogName}`,
  };
  writeFileSync(
    join(site, ".env.local"),
    "# Written by scripts/prebuild.mjs for the %VITE_...% placeholders in the HTML.\n" +
      Object.entries(env)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
  );
  writeFileSync(
    join(publicDir, "release.json"),
    JSON.stringify(
      {
        tag,
        version: tag.slice(1),
        // Left out of local builds, which no run made.
        run,
        downloads: [...PLATFORMS.map((p) => `wvd-${p}.tar.gz`), "SHA256SUMS"].map(
          (file) => `${downloadBase}/${file}`,
        ),
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(
    join(publicDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url></urlset>\n`,
  );
  // Generated, not copied: the Sitemap line needs the absolute origin.
  writeFileSync(
    join(publicDir, "robots.txt"),
    `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`,
  );

  console.log(`prebuild: ${tag} for ${origin}`);
  console.log(`prebuild: ${ogName}, ${png.length} bytes`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`prebuild: ${error.message}`);
    process.exit(1);
  });
}
