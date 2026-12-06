// The page-specific half of the build, run before `vp build`:
//
// 1. Convert the captured frames (demo/frames/*.ans, from demo/capture.sh) from ANSI to SVG
//    files in frames/, which the HTML references and Vite fingerprints into /assets/.
// 2. Render the 1200x630 share image with Playwright's Chromium as public/og.<hash>.png, and
//    the favicon as public/apple-touch-icon.png and public/favicon.ico.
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
// tmux capture-pane -e prints the finished screen: one line per row, with SGR codes for bold,
// italic, and reverse video. Each frame becomes an SVG on a fixed cell grid, so it lines up
// with any monospace font. Every colored element has a class naming its role, such as
// fill-fg, so the page's CSS can recolor the inline hero for the visitor's color scheme.

// wvd sets no colors since 0.6.0, so a frame has only the terminal's text, bold and background
// colors, swapped by reverse video. Frames are drawn in macOS Terminal's Clear Light and Clear
// Dark profiles, without their translucency, so the demo looks like wvd in a terminal that
// matches the visitor's color scheme. main() checks these against the --term-* colors in
// styles.css, and every pair a frame draws is checked for contrast below.
//
// Each frame sits in a macOS Terminal window: a title bar (bar) with the title (title) and the
// close, minimize and zoom buttons, the line under it (rule) and the window's outline (edge).
// The colors are measured from Terminal windows in macOS's light and dark modes, except the
// light edge: a light window's outline is its shadow, so a gray line stands in for it.
export const PALETTES = {
  light: {
    fg: "#3a4850",
    bold: "#303c43",
    bg: "#ffffff",
    bar: "#ffffff",
    title: "#6c6c6c",
    rule: "#e7e7e7",
    edge: "#d4d4d4",
    close: "#ef978a",
    minimize: "#f7d167",
    zoom: "#a3d97f",
  },
  dark: {
    fg: "#e5e5e5",
    bold: "#f0f0f0",
    bg: "#212733",
    bar: "#373636",
    title: "#b4b4b4",
    rule: "#494f5a",
    edge: "#3a404c",
    close: "#e8735f",
    minimize: "#f6c800",
    zoom: "#65c200",
  },
};
// The share image has no accent, like the page: neutral text on a dark system-style
// background, around the hero frame in Clear Dark.
const OG_TEXT = "#f0f0f0";
const OG_BG = "#121212";

const FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace";
const CELL_WIDTH = 10;
const CELL_HEIGHT = 20;
const FONT_SIZE = 16;
// Alphabetic baseline within a cell, for a font whose ascent is about 0.8em.
const BASELINE = 15;
const PADDING = 12;
// The window's title bar, corners and buttons, measured from a Terminal window and scaled to
// the frame's cells, which are about 1.4 times the size of Terminal's.
export const TITLE_BAR = 44;
const WINDOW_RADIUS = 20;
const BUTTONS = [
  { cx: 23, role: "close" },
  { cx: 55, role: "minimize" },
  { cx: 88, role: "zoom" },
];
const WINDOW_TITLE = "wvd";
const TITLE_FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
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
const PLAIN = { bold: false, italic: false, reverse: false };

/** Parse a tmux capture into rows of cells: { ch, bold, italic, reverse }. */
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
    // Resets to the default colors, which tmux prints and are the only colors wvd uses.
    else if (code === 39 || code === 49) continue;
    else if ((code >= 30 && code <= 48) || (code >= 90 && code <= 107)) {
      throw new Error(`row ${row + 1}: wvd sets no colors, but found SGR ${JSON.stringify(sgr)}`);
    } else {
      throw new Error(`row ${row + 1}: unsupported SGR ${JSON.stringify(sgr)}`);
    }
  }
  return next;
}

// Which palette color draws a cell's text and which its background. Bold text takes the
// profile's bold color, and reverse video swaps it with the background, as Terminal does.
const textRole = (cell) => (cell.bold ? "bold" : "fg");
const fgRole = (cell) => (cell.reverse ? "bg" : textRole(cell));
const bgRole = (cell) => (cell.reverse ? textRole(cell) : "bg");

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
 * Render parsed cells as SVG in one palette. Colors are presentation attributes, never style
 * attributes, so the SVG works under a CSP without 'unsafe-hashes'.
 *
 * Returns the SVG text and every foreground and background color pair it draws.
 */
export function renderSvg(grid, palette = PALETTES.dark) {
  const rows = grid.length;
  const columns = grid[0].length;
  const width = columns * CELL_WIDTH + 2 * PADDING;
  const height = TITLE_BAR + rows * CELL_HEIGHT + 2 * PADDING;
  const x = (column) => PADDING + column * CELL_WIDTH;
  const y = (row) => PADDING + row * CELL_HEIGHT;
  const pairs = new Map();
  const pair = (fg, bg, what) => pairs.set(`${fg} ${bg}`, { fg, bg, what });

  const r = WINDOW_RADIUS;
  pair(palette.title, palette.bar, "window title");
  const paint = (kind, role) => `class="${kind}-${role}" ${kind}="${palette[role]}"`;

  // Backgrounds: one rect per run of reversed cells, which show their text color behind them.
  const rects = [];
  for (let row = 0; row < rows; row++) {
    for (let start = 0; start < columns;) {
      let end = start + 1;
      const role = bgRole(grid[row][start]);
      while (end < columns && bgRole(grid[row][end]) === role) end++;
      if (role !== "bg") {
        rects.push(
          `<rect ${paint("fill", role)} x="${x(start)}" y="${y(row)}" width="${(end - start) * CELL_WIDTH}" height="${CELL_HEIGHT}"/>`,
        );
      }
      start = end;
    }
  }

  // Box drawing: half-cell segments from each cell's center to the edges it connects,
  // merged into lines per color, the way terminal emulators draw borders.
  const horizontal = new Map(); // "role heavy" -> row -> [[x1, x2]]
  const vertical = new Map(); // "role heavy" -> column -> [[y1, y2]]
  const add = (map, color, key, a, b) => {
    if (!map.has(color)) map.set(color, new Map());
    const lines = map.get(color);
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push([a, b]);
  };
  // Text runs: cells with the same style, split at gaps of two or more spaces, so spacing
  // never depends on how SVG collapses whitespace.
  const texts = new Map(); // "role bold italic" -> [svg]
  for (let row = 0; row < rows; row++) {
    let run = [];
    const flush = () => {
      const text = run.map((c) => c.ch).join("");
      const trimmed = text.trimEnd();
      const lead = trimmed.length - trimmed.trimStart().length;
      const body = trimmed.slice(lead);
      if (body) {
        const first = run[lead];
        const role = fgRole(first);
        const key = `${role} ${first.bold} ${first.italic}`;
        if (!texts.has(key)) texts.set(key, []);
        const length = Array.from(body).length * CELL_WIDTH;
        texts
          .get(key)
          .push(
            `<text x="${x(first.column)}" y="${y(row) + BASELINE}" textLength="${length}">${escapeXml(body)}</text>`,
          );
        for (const cell of run.slice(lead, lead + Array.from(body).length)) {
          pair(palette[role], palette[bgRole(cell)], `text in row ${row + 1}`);
        }
      }
      run = [];
    };
    for (let column = 0; column < columns; column++) {
      const cell = { ...grid[row][column], column };
      const box = BOX[cell.ch];
      if (box) {
        flush();
        const role = fgRole(cell);
        pair(palette[role], palette[bgRole(cell)], `border in row ${row + 1}`);
        const stroke = `${role} ${HEAVY.has(cell.ch)}`;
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
    const [role, heavy] = stroke.split(" ");
    const strokeWidth = heavy === "true" ? ' stroke-width="2"' : "";
    paths.push(`<path ${paint("stroke", role)}${strokeWidth} d="${d}"/>`);
  }

  const textGroups = [...texts].map(([key, items]) => {
    const [role, bold, italic] = key.split(" ");
    const weight = bold === "true" ? ' font-weight="bold"' : "";
    const slant = italic === "true" ? ' font-style="italic"' : "";
    return `<g ${paint("fill", role)}${weight}${slant}>${items.join("")}</g>`;
  });

  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      `<rect ${paint("fill", "bg")} width="${width}" height="${height}" rx="${WINDOW_RADIUS}"/>` +
      `<path ${paint("fill", "bar")} d="M0 ${TITLE_BAR}V${r}A${r} ${r} 0 0 1 ${r} 0H${width - r}A${r} ${r} 0 0 1 ${width} ${r}V${TITLE_BAR}Z"/>` +
      `<path ${paint("stroke", "rule")} d="M0 ${TITLE_BAR - 0.5}H${width}"/>` +
      BUTTONS.map(
        (b) => `<circle ${paint("fill", b.role)} cx="${b.cx}" cy="${TITLE_BAR / 2}" r="9.5"/>`,
      ).join("") +
      `<text ${paint("fill", "title")} x="118" y="${TITLE_BAR / 2 + 6.5}" font-family="${TITLE_FONT}" font-size="18" font-weight="600">${WINDOW_TITLE}</text>` +
      `<rect ${paint("stroke", "edge")} fill="none" x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${WINDOW_RADIUS - 0.5}"/>` +
      `<g transform="translate(0 ${TITLE_BAR})">` +
      `<g shape-rendering="crispEdges">${rects.join("")}</g>` +
      `<g fill="none" stroke-width="1" shape-rendering="crispEdges">${paths.join("")}</g>` +
      `<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">${textGroups.join("")}</g>` +
      `</g></svg>`,
    pairs: [...pairs.values()],
  };
}

/** Render one capture, failing if any color pair is under the minimum contrast. */
export function frameToSvg(ansi, { columns, rows, name, palette = PALETTES.dark }) {
  const { svg, pairs } = renderSvg(parseAnsi(ansi, columns, rows), palette);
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

/** The 1200x630 share image: the icon, wordmark and headline over the hero frame,
 * screenshotted in Chromium. No version number, since platforms cache the image. */
async function ogImage(browser, heroSvg, favicon) {
  const frameWidth = Number(heroSvg.match(/width="(\d+)"/)[1]);
  const frameHeight = Number(heroSvg.match(/height="(\d+)"/)[1]);
  const height = 440;
  const width = Math.round((height * frameWidth) / frameHeight);
  const frame = heroSvg.replace(
    /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="\d+" height="\d+"/,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"`,
  );
  const page = await browser.newPage({
    colorScheme: "dark",
    viewport: { width: 1200, height: 630 },
  });
  try {
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:${OG_BG}">` +
        `<div style="display:flex;align-items:center;justify-content:center;gap:20px;height:150px;font:bold 56px ${FONT_FAMILY};color:${OG_TEXT}">` +
        `${sized(favicon, 64)}<span>wvd</span>` +
        `<span style="margin-inline-start:16px;font-size:42px">Pick up where you left off.</span></div>` +
        `<div style="inline-size:${width}px;margin-inline:auto">${frame}</div></body></html>`,
    );
    const png = await page.screenshot({ type: "png" });
    if (png.length > OG_BUDGET) {
      throw new Error(`og.png is ${png.length} bytes, over the ${OG_BUDGET} byte budget`);
    }
    return png;
  } finally {
    await page.close();
  }
}

/** The favicon SVG at a fixed pixel size, for screenshots. */
const sized = (svg, size) => svg.replace("<svg ", `<svg width="${size}" height="${size}" `);

/** The favicon as PNGs for what takes no SVG: favicon.ico, which browsers and bots request
 * by path, and apple-touch-icon.png for iOS home screens. A PNG can't follow the color
 * scheme, so both use the dark tile. */
async function iconFiles(browser, favicon) {
  const tile = favicon.match(/prefers-color-scheme:\s*dark\)\s*\{\s*\.t\{fill:(#[0-9a-f]{6})/)?.[1];
  if (!tile) throw new Error("favicon.svg must give its tile (.t) a dark fill");
  const page = await browser.newPage({
    colorScheme: "dark",
    viewport: { width: 180, height: 180 },
  });
  try {
    // iOS rounds the corners itself, so the touch icon fills the whole square with the tile.
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:${tile}">` +
        `<style>svg .t{stroke:none}</style>${sized(favicon, 180)}</body></html>`,
    );
    const touch = await page.screenshot({ type: "png" });
    await page.setViewportSize({ width: 32, height: 32 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0">${sized(favicon, 32)}</body></html>`,
    );
    const png = await page.screenshot({ type: "png", omitBackground: true });
    return { touch, ico: icoFromPng(png, 32) };
  } finally {
    await page.close();
  }
}

/** An .ico file holding one PNG image, which every current browser reads. */
function icoFromPng(png, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(size, 6);
  header.writeUInt8(size, 7);
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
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
  const styles = readFileSync(join(site, "styles.css"), "utf8");
  const ratio = `aspect-ratio: ${columns * CELL_WIDTH + 2 * PADDING} / ${TITLE_BAR + rows * CELL_HEIGHT + 2 * PADDING}`;
  if (!styles.includes(ratio)) throw new Error(`styles.css must give frames ${ratio}`);
  // The CSS recolors the inline hero, and the storyboard files are drawn in PALETTES, so both
  // must use the same colors.
  for (const [scheme, palette] of Object.entries(PALETTES)) {
    for (const [role, color] of Object.entries(palette)) {
      const token = `--term-${role}-${scheme}: ${color};`;
      if (!styles.includes(token)) throw new Error(`styles.css must define ${token}`);
    }
  }

  const out = join(site, "frames");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  // name.svg is drawn in Clear Dark, which the share image uses, and name-light.svg in Clear
  // Light for storyboard images. The inline hero needs no light file: the page's CSS recolors
  // it.
  const svgs = {};
  for (const name of FRAMES) {
    const ansi = readFileSync(join(framesDir, `${name}.ans`), "utf8");
    for (const [scheme, palette] of Object.entries(PALETTES)) {
      const svg = frameToSvg(ansi, { columns, rows, name: `${name} (${scheme})`, palette });
      if (scheme === "dark") {
        svgs[name] = svg;
        writeFileSync(join(out, `${name}.svg`), svg);
      } else if (name !== "hero") {
        writeFileSync(join(out, `${name}-light.svg`), svg);
      }
    }
  }

  const publicDir = join(site, "public");
  for (const name of readdirSync(publicDir)) {
    if (/^og\.[0-9a-f]+\.png$/.test(name)) rmSync(join(publicDir, name));
  }
  const favicon = readFileSync(join(publicDir, "favicon.svg"), "utf8");
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  let png, icons;
  try {
    png = await ogImage(browser, svgs.hero, favicon);
    icons = await iconFiles(browser, favicon);
  } finally {
    await browser.close();
  }
  const ogName = `og.${createHash("sha256").update(png).digest("hex").slice(0, 10)}.png`;
  writeFileSync(join(publicDir, ogName), png);
  writeFileSync(join(publicDir, "apple-touch-icon.png"), icons.touch);
  writeFileSync(join(publicDir, "favicon.ico"), icons.ico);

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
