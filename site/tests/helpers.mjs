// Shared paths and parsers for the site tests.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const site = join(dirname(fileURLToPath(import.meta.url)), "..");
export const repo = join(site, "..");
export const dist = join(site, "dist");

export const read = (path) => readFileSync(path, "utf8");
export const readDist = (name) => {
  const path = join(dist, name);
  if (!existsSync(path)) throw new Error(`${path} is missing; run the build first`);
  return read(path);
};

/** The server under test: SITE_URL, or the local wrangler dev server. */
export const siteUrl = (process.env.SITE_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");

/** Viewports the plan checks the first screen at. */
export const viewports = {
  mobile: { width: 412, height: 823 },
  desktop: { width: 1350, height: 940 },
  narrow: { width: 320, height: 640 },
  wide: { width: 1920, height: 1080 },
};

/** Parse _headers into rules of { pattern, set: Map, detach: Set }. */
export function parseHeaders(text) {
  const rules = [];
  let rule;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      const pattern = new RegExp(
        `^${line
          .trim()
          .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")}$`,
      );
      rule = { pattern, set: new Map(), detach: new Set() };
      rules.push(rule);
    } else if (line.trim().startsWith("! ")) {
      rule.detach.add(line.trim().slice(2).toLowerCase());
    } else {
      const text = line.trim();
      const colon = text.indexOf(":");
      rule.set.set(text.slice(0, colon).toLowerCase(), text.slice(colon + 1).trim());
    }
  }
  return rules;
}

/** The headers _headers declares for a path, applying rules in file order. */
export function expectedHeaders(rules, path) {
  const headers = new Map();
  for (const rule of rules) {
    if (!rule.pattern.test(path)) continue;
    for (const name of rule.detach) headers.delete(name);
    for (const [name, value] of rule.set) headers.set(name, value);
  }
  return headers;
}

/** The text a reader sees outside the terminal frames: no SVG, style, script or tags. */
export function pageText(html) {
  return html
    .replace(/<svg[\s\S]*?<\/svg\s*>/g, " ")
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/** Width and height of a PNG, from its IHDR chunk. */
export function pngSize(buffer) {
  if (buffer.toString("latin1", 1, 4) !== "PNG") throw new Error("not a PNG");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Rust source with #[cfg(test)] items removed, matching braces outside strings. */
export function withoutTestModules(source) {
  let out = source;
  for (;;) {
    const start = out.indexOf("#[cfg(test)]");
    if (start < 0) return out;
    const open = out.indexOf("{", start);
    let depth = 0;
    let end = open;
    let inString = false;
    for (; end < out.length; end++) {
      const c = out[end];
      if (inString) {
        if (c === "\\") end++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) break;
    }
    out = out.slice(0, start) + out.slice(end + 1);
  }
}
