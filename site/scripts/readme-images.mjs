// Writes the README's screenshots from the hero frame on the live homepage, so the README
// shows the same release screen as the site without capturing the demo locally.
//
// The page inlines the hero in Clear Dark and recolors it with CSS. GitHub shows the README
// file as an image with no page CSS, so this writes a dark copy as served and a light copy
// with each fill-ROLE and stroke-ROLE color swapped for its PALETTES.light value.
//
// Environment:
//   SITE_ORIGIN  the site to read (default: https://wvd.ieraasyl.workers.dev)
//
// Usage: pnpm readme-images

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PALETTES } from "./prebuild.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const OUT = join(repo, ".github", "readme");

/** The hero frame's inline SVG from the homepage HTML, as a standalone SVG file. */
export function heroSvg(html) {
  const figure = html.match(/<figure class="hero-frame">\s*(<svg\b[\s\S]*?<\/svg>)/);
  if (!figure) throw new Error("the homepage has no inline SVG in figure.hero-frame");
  // The page's "frame" class sizes the inline SVG. A file needs no class.
  return figure[1].replace(/^<svg class="frame" /, "<svg ") + "\n";
}

/** Recolors a frame drawn in PALETTES.dark with the palette for another scheme. */
export function recolor(svg, palette) {
  let swapped = 0;
  const out = svg.replace(
    /class="(fill|stroke)-([a-z]+)"(\s+)(fill|stroke)="#[0-9a-f]{6}"/g,
    (match, kind, role, space, attr) => {
      if (kind !== attr) throw new Error(`${match} sets ${attr} on a ${kind} class`);
      if (!(role in palette)) throw new Error(`no ${role} color in the palette`);
      swapped++;
      return `class="${kind}-${role}"${space}${attr}="${palette[role]}"`;
    },
  );
  const unclassed = out.match(
    /(?<!class="(?:fill|stroke)-[a-z]+"\s+)(?:fill|stroke)="#[0-9a-f]{6}"/,
  );
  if (unclassed) throw new Error(`${unclassed[0]} has no fill-ROLE or stroke-ROLE class`);
  if (!swapped) throw new Error("the frame has no colors to swap");
  return out;
}

async function main() {
  const origin = (process.env.SITE_ORIGIN ?? "https://wvd.ieraasyl.workers.dev").replace(
    /\/+$/,
    "",
  );
  const response = await fetch(`${origin}/`);
  if (!response.ok) throw new Error(`${origin}/ returned ${response.status}`);
  const dark = heroSvg(await response.text());
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "wvd-dark.svg"), recolor(dark, PALETTES.dark));
  writeFileSync(join(OUT, "wvd-light.svg"), recolor(dark, PALETTES.light));
  console.log(`readme-images: wrote .github/readme/wvd-dark.svg and wvd-light.svg from ${origin}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`readme-images: ${error.message}`);
    process.exit(1);
  });
}
