// Build the wvd homepage into dist/. Node built-ins only, plus rsvg-convert and oxipng for
// the preview image.
//
// 1. Fill template.html with the release data and the captured demo frames.
// 2. Convert the frames (demo/frames/*.ans, from demo/capture.sh) from ANSI to SVG.
// 3. Minify the CSS, JS and HTML a little: comments and whitespace only.
// 4. Hash the inline <style> and <script> into the Content-Security-Policy in _headers.
// 5. Give the other files content-hashed names under /a/.
//
// Environment:
//   SITE_ORIGIN  https:// origin the site is served from, for canonical and og: URLs
//   RELEASE_TAG  the release the page describes, such as v1.2.3
//   FRAMES_DIR   captured frames (default: demo/frames)
//
// Usage: SITE_ORIGIN=https://... RELEASE_TAG=v1.2.3 node site/build.mjs

import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { brotliCompressSync, constants as zlib } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------------------
// ANSI to SVG
//
// tmux capture-pane -e prints the finished screen: one line per row, with SGR codes for
// colors and bold. Each frame becomes an SVG on a fixed cell grid, so it lines up with any
// monospace font.

// A fixed dark terminal palette for the 16 ANSI colors wvd uses (it only uses named colors).
// Each color has a foreground and a background value, a deliberate choice for contrast: one
// dark gray can't be light enough for dim text on the terminal background and also dark
// enough behind the highlighted row's cyan text. Every pair that appears is checked below.
const PALETTE = {
  defaultFg: '#c9d1d9',
  defaultBg: '#0d1117',
  fg: [
    '#6e7681', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4',
    '#8b949e', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#f0f6fc',
  ],
  bg: [
    '#010409', '#5d0f12', '#033a16', '#4b2900', '#0c2d6b', '#3c1e70', '#0b3b40', '#6e7681',
    '#30363d', '#78191b', '#04260f', '#693e00', '#051d4d', '#271052', '#05343a', '#b1bac4',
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
  '─': 'rl', '│': 'ud', '┌': 'rd', '┐': 'dl', '└': 'ur', '┘': 'ul',
  '├': 'urd', '┤': 'udl', '┬': 'rdl', '┴': 'url', '┼': 'urdl',
};

/** Parse a tmux capture into rows of cells: { ch, fg, bg, bold }, with null for defaults. */
export function parseAnsi(text, columns, rows) {
  const lines = text.replace(/\n$/, '').split('\n');
  if (lines.length !== rows) throw new Error(`expected ${rows} rows, found ${lines.length}`);
  // tmux only prints a code when the style changes, so a style carries over to later rows.
  let style = { fg: null, bg: null, bold: false };
  return lines.map((line, row) => {
    const cells = [];
    const pattern = /\x1b\[([0-9;:]*)m|([^\x1b])|(\x1b)/gsu;
    for (const [, sgr, ch, stray] of line.matchAll(pattern)) {
      if (stray) throw new Error(`row ${row + 1}: unsupported escape sequence`);
      if (sgr !== undefined) {
        style = applySgr(style, sgr, row);
      } else {
        if (ch < ' ') throw new Error(`row ${row + 1}: control character ${JSON.stringify(ch)}`);
        cells.push({ ch, ...style });
      }
    }
    if (cells.length > columns) {
      throw new Error(`row ${row + 1} has ${cells.length} cells, more than ${columns}`);
    }
    while (cells.length < columns) cells.push({ ch: ' ', fg: null, bg: null, bold: false });
    return cells;
  });
}

function applySgr(style, sgr, row) {
  const next = { ...style };
  const codes = sgr === '' ? [0] : sgr.split(/[;:]/).map(Number);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 0) Object.assign(next, { fg: null, bg: null, bold: false });
    else if (code === 1) next.bold = true;
    else if (code === 22) next.bold = false;
    else if (code >= 30 && code <= 37) next.fg = code - 30;
    else if (code >= 90 && code <= 97) next.fg = code - 90 + 8;
    else if (code === 39) next.fg = null;
    else if (code >= 40 && code <= 47) next.bg = code - 40;
    else if (code >= 100 && code <= 107) next.bg = code - 100 + 8;
    else if (code === 49) next.bg = null;
    else if ((code === 38 || code === 48) && codes[i + 1] === 5 && codes[i + 2] < 16) {
      next[code === 38 ? 'fg' : 'bg'] = codes[i + 2];
      i += 2;
    } else {
      throw new Error(`row ${row + 1}: unsupported SGR ${JSON.stringify(sgr)}`);
    }
  }
  return next;
}

const fgColor = (cell) => (cell.fg === null ? PALETTE.defaultFg : PALETTE.fg[cell.fg]);
const bgColor = (cell) => (cell.bg === null ? PALETTE.defaultBg : PALETTE.bg[cell.bg]);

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
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Render parsed cells as SVG. Colors are presentation attributes, never style attributes,
 * so the SVG works under a CSP without 'unsafe-hashes'.
 *
 * Options: title and titleId add a <title> and the attributes for inline use as an image.
 * Returns the SVG text and every foreground and background color pair it draws.
 */
export function renderSvg(grid, { title, titleId } = {}) {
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
    for (let start = 0; start < columns; ) {
      let end = start + 1;
      const color = bgColor(grid[row][start]);
      while (end < columns && bgColor(grid[row][end]) === color) end++;
      if (color !== PALETTE.defaultBg) {
        rects.push(`<rect x="${x(start)}" y="${y(row)}" width="${(end - start) * CELL_WIDTH}" height="${CELL_HEIGHT}" fill="${color}"/>`);
      }
      start = end;
    }
  }

  // Box drawing: half-cell segments from each cell's center to the edges it connects,
  // merged into lines per color, the way terminal emulators draw borders.
  const horizontal = new Map(); // color -> row -> [[x1, x2]]
  const vertical = new Map(); // color -> column -> [[y1, y2]]
  const add = (map, color, key, a, b) => {
    if (!map.has(color)) map.set(color, new Map());
    const lines = map.get(color);
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push([a, b]);
  };
  // Text runs: cells with the same style, split at gaps of two or more spaces, so spacing
  // never depends on how SVG collapses whitespace.
  const texts = new Map(); // "fill bold" -> [svg]
  for (let row = 0; row < rows; row++) {
    let run = [];
    const flush = () => {
      const text = run.map((c) => c.ch).join('');
      const trimmed = text.trimEnd();
      const lead = trimmed.length - trimmed.trimStart().length;
      const body = trimmed.slice(lead);
      if (body) {
        const first = run[lead];
        const fill = fgColor(first);
        const key = `${fill} ${first.bold}`;
        if (!texts.has(key)) texts.set(key, []);
        const length = Array.from(body).length * CELL_WIDTH;
        texts.get(key).push(`<text x="${x(first.column)}" y="${y(row) + BASELINE}" textLength="${length}">${escapeXml(body)}</text>`);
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
        const cx = x(column) + CELL_WIDTH / 2;
        const cy = y(row) + CELL_HEIGHT / 2;
        if (box.includes('l')) add(horizontal, color, cy, x(column), cx);
        if (box.includes('r')) add(horizontal, color, cy, cx, x(column + 1));
        if (box.includes('u')) add(vertical, color, cx, y(row), cy);
        if (box.includes('d')) add(vertical, color, cx, cy, y(row + 1));
        continue;
      }
      const previous = run[run.length - 1];
      const sameStyle =
        previous && previous.fg === cell.fg && previous.bg === cell.bg && previous.bold === cell.bold;
      const gap = cell.ch === ' ' && previous?.ch === ' ' && run.at(-2)?.ch !== ' ';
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
  for (const color of new Set([...horizontal.keys(), ...vertical.keys()])) {
    const d = [
      ...segments(horizontal.get(color) ?? new Map(), (cy, a, b) => `M${a} ${cy}H${b}`),
      ...segments(vertical.get(color) ?? new Map(), (cx, a, b) => `M${cx} ${a}V${b}`),
    ].join('');
    paths.push(`<path d="${d}" stroke="${color}"/>`);
  }

  const textGroups = [...texts].map(([key, items]) => {
    const [fill, bold] = key.split(' ');
    return `<g fill="${fill}"${bold === 'true' ? ' font-weight="bold"' : ''}>${items.join('')}</g>`;
  });

  const label = title
    ? ` role="img" aria-labelledby="${titleId}"`
    : '';
  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${label}>` +
      (title ? `<title id="${titleId}">${escapeXml(title)}</title>` : '') +
      `<rect width="${width}" height="${height}" rx="6" fill="${PALETTE.defaultBg}"/>` +
      `<g shape-rendering="crispEdges">${rects.join('')}</g>` +
      `<g fill="none" stroke-width="1" shape-rendering="crispEdges">${paths.join('')}</g>` +
      `<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">${textGroups.join('')}</g>` +
      `</svg>`,
    pairs: [...pairs.values()],
  };
}

/** Render one capture, failing if any color pair is under the minimum contrast. */
export function frameToSvg(ansi, { columns, rows, name, ...options }) {
  const { svg, pairs } = renderSvg(parseAnsi(ansi, columns, rows), options);
  const low = pairs
    .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
    .filter((p) => p.ratio < MIN_CONTRAST);
  if (low.length) {
    const list = low.map((p) => `${p.fg} on ${p.bg} (${p.ratio.toFixed(2)}:1, ${p.what})`);
    throw new Error(`${name}: contrast under ${MIN_CONTRAST}:1: ${list.join('; ')}`);
  }
  return svg;
}

// ---------------------------------------------------------------------------------------

// Bytes budget for the compressed document: the first round trip of a new connection.
const HTML_BUDGET = 14 * 1024;
const OG_BUDGET = 300 * 1024;
const PLATFORMS = ['macos-arm64', 'macos-x86_64', 'linux-arm64', 'linux-x86_64'];

const sha256 = (data) => createHash('sha256').update(data);
const fingerprint = (data) => sha256(data).digest('hex').slice(0, 10);
const cspHash = (text) => `'sha256-${sha256(text).digest('base64')}'`;
const escapeHtml = (s) => escapeXml(s).replace(/'/g, '&#39;');

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

// Block comments and whole-line // comments only, and indentation. Line breaks stay, so
// nothing depends on automatic semicolon insertion.
function minifyJs(js) {
  return js
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .join('\n');
}

// HTML comments, data-claim attributes (only the copy check reads them) and indentation.
// Content lines in the templates' <pre> blocks start at column 0, so they are unchanged.
function minifyHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/ data-claim="[^"]*"/g, '')
    .split('\n')
    .map((line) => line.replace(/^\s+/, ''))
    .filter(Boolean)
    .join('\n');
}

/** Replace every {{name}} from values, failing on any unknown placeholder. */
function fill(template, values, what) {
  const out = template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!(name in values)) throw new Error(`${what}: no value for {{${name}}}`);
    return values[name];
  });
  return out;
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') throw new Error(`${command} is required`);
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.stderr || result.error?.message}`);
  }
}

function settings() {
  const origin = (process.env.SITE_ORIGIN ?? '').replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$/.test(origin)) {
    throw new Error('SITE_ORIGIN must be set to an https:// origin, such as https://example.com');
  }
  const tag = process.env.RELEASE_TAG ?? '';
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) {
    throw new Error('RELEASE_TAG must be set to a release tag such as v1.2.3');
  }
  const frames = resolve(process.env.FRAMES_DIR ?? join(here, 'demo', 'frames'));
  return { origin, tag, frames };
}

/** The 1200x630 preview image: wordmark, headline and the hero frame. No version number,
 * since platforms cache the image. */
function ogImage(heroGrid, dist) {
  // Scaled below one pixel per unit, librsvg drops some crispEdges lines, such as pane
  // borders, so the preview draws them antialiased.
  const frame = renderSvg(heroGrid).svg.replace(
    '<g fill="none" stroke-width="1" shape-rendering="crispEdges">',
    '<g fill="none" stroke-width="1">',
  );
  const frameWidth = Number(frame.match(/width="(\d+)"/)[1]);
  const frameHeight = Number(frame.match(/height="(\d+)"/)[1]);
  const height = 440;
  const width = Math.round((height * frameWidth) / frameHeight);
  const nested = frame.replace(
    /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="\d+" height="\d+"/,
    `<svg x="${(1200 - width) / 2}" y="150" width="${width}" height="${height}"`,
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">` +
    `<rect width="1200" height="630" fill="#010409"/>` +
    `<g font-family="${FONT_FAMILY}" font-weight="bold">` +
    `<text x="${(1200 - width) / 2}" y="105" font-size="56" fill="${PALETTE.fg[6]}">wvd</text>` +
    `<text x="${(1200 - width) / 2 + 150}" y="105" font-size="42" fill="${PALETTE.fg[15]}">Pick up where you left off.</text>` +
    `</g>${nested}</svg>`;
  const source = join(dist, 'og.svg');
  const png = join(dist, 'og.png');
  writeFileSync(source, svg);
  run('rsvg-convert', ['--width=1200', '--height=630', '--output', png, source]);
  run('oxipng', ['--quiet', '--opt', '4', '--strip', 'safe', png]);
  const data = readFileSync(png);
  rmSync(source);
  rmSync(png);
  if (data.length > OG_BUDGET) {
    throw new Error(`og.png is ${data.length} bytes, over the ${OG_BUDGET} byte budget`);
  }
  return data;
}

function main() {
  const { origin, tag, frames: framesDir } = settings();
  const dist = join(here, 'dist');
  const assets = join(dist, 'a');
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });

  const demo = JSON.parse(readFileSync(join(here, 'demo', 'frames.json'), 'utf8'));
  const { columns, rows } = demo;
  const frame = Object.fromEntries(demo.frames.map((f) => [f.name, f]));
  for (const name of ['hero', 'search', 'extras', 'play-next']) {
    if (!frame[name]) throw new Error(`frames.json has no ${name} frame`);
  }
  const ansi = (name) => readFileSync(join(framesDir, `${name}.ans`), 'utf8');

  // Write a file under /a/ with its content hash in the name, and return its URL.
  const asset = (base, extension, data) => {
    const name = `${base}.${fingerprint(data)}.${extension}`;
    writeFileSync(join(assets, name), data);
    return `/a/${name}`;
  };

  const heroGrid = parseAnsi(ansi('hero'), columns, rows);
  const values = {
    origin,
    version: tag,
    download_base: `https://github.com/ieraasyl/wvd/releases/download/${tag}`,
    hero_svg: frameToSvg(ansi('hero'), {
      columns, rows, name: 'hero', title: frame.hero.alt, titleId: 'hero-title',
    }).replace('<svg ', '<svg class="frame" '),
    frame_width: columns * CELL_WIDTH + 2 * PADDING,
    frame_height: rows * CELL_HEIGHT + 2 * PADDING,
    og_image: asset('og', 'png', ogImage(heroGrid, dist)),
  };
  for (const name of ['search', 'extras', 'play-next']) {
    const key = name.replace('-', '_');
    values[`frame_${key}`] = asset(`frame-${name}`, 'svg', frameToSvg(ansi(name), { columns, rows, name }));
    values[`alt_${key}`] = escapeHtml(frame[name].alt);
  }

  const css = readFileSync(join(here, 'styles.css'), 'utf8');
  const ratio = `aspect-ratio: ${values.frame_width} / ${values.frame_height}`;
  if (!css.includes(ratio)) throw new Error(`styles.css must give storyboard images ${ratio}`);
  const style = minifyCss(css);
  const script = minifyJs(readFileSync(join(here, 'copy.js'), 'utf8'));
  const page = (file, extra) =>
    minifyHtml(fill(readFileSync(file, 'utf8'), { ...values, ...extra }, file)) + '\n';
  const index = page(join(here, 'template.html'), { style, script });
  const notFound = page(join(here, 'public', '404.html'), { style });

  // The budget the plan sets for the first round trip.
  const compressed = brotliCompressSync(index, {
    params: { [zlib.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  if (compressed > HTML_BUDGET) {
    throw new Error(`index.html is ${compressed} bytes with brotli, over ${HTML_BUDGET}`);
  }

  writeFileSync(join(dist, 'index.html'), index);
  writeFileSync(join(dist, '404.html'), notFound);
  copyFileSync(join(here, 'public', 'favicon.svg'), join(dist, 'favicon.svg'));
  writeFileSync(join(dist, 'robots.txt'), fill(readFileSync(join(here, 'public', 'robots.txt'), 'utf8'), values, 'robots.txt'));
  writeFileSync(
    join(dist, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url></urlset>\n`,
  );
  writeFileSync(
    join(dist, 'release.json'),
    JSON.stringify({
      tag,
      version: tag.slice(1),
      downloads: [...PLATFORMS.map((p) => `wvd-${p}.tar.gz`), 'SHA256SUMS'].map(
        (file) => `${values.download_base}/${file}`,
      ),
    }, null, 2) + '\n',
  );

  // Both pages inline the same stylesheet, so one style hash covers them. Cloudflare applies
  // _headers rules in file order, so the og rule comes after /* to replace its CORP.
  const csp = [
    "default-src 'none'",
    `script-src ${cspHash(script)}`,
    `style-src ${cspHash(style)}`,
    "img-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; ');
  writeFileSync(
    join(dist, '_headers'),
    [
      '/*',
      `  Content-Security-Policy: ${csp}`,
      '  Strict-Transport-Security: max-age=63072000',
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=(), usb=()',
      '  Cross-Origin-Opener-Policy: same-origin',
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Frame-Options: DENY',
      '',
      '/a/og.*',
      '  ! Cross-Origin-Resource-Policy',
      '  Cross-Origin-Resource-Policy: cross-origin',
      '',
      '/a/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '',
    ].join('\n'),
  );

  console.log(`build: ${tag} for ${origin}`);
  console.log(`build: index.html ${index.length} bytes, ${compressed} with brotli`);
  console.log(`build: og image ${values.og_image}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`build: ${error.message}`);
    process.exit(1);
  }
}
