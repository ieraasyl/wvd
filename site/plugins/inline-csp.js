// Inline the built CSS and JS into every page, so the Content-Security-Policy can pin their
// exact bytes with two SHA-256 hashes, and write those hashes into _headers. Also inline any
// <img data-inline> SVG, such as the hero frame, so it paints with the HTML and needs no
// request of its own.
//
// Runs on the finished bundle in memory, after Vite has written the HTML. It fails the build
// whenever inline code could not work or one pair of hashes could not cover every page.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlib } from "node:zlib";

// The first round trip of a new connection.
const HTML_BUDGET = 14 * 1024;

const cspHash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

export default function inlineCsp({ template = "headers.template" } = {}) {
  return {
    name: "inline-csp",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const files = Object.values(bundle);
        const pages = files.filter((f) => f.fileName.endsWith(".html"));
        const chunks = files.filter((f) => f.type === "chunk");
        if (chunks.length !== 1) this.error(`expected one script chunk, got ${chunks.length}`);
        const [chunk] = chunks;
        if (chunk.imports.length || chunk.dynamicImports.length) {
          this.error(`${chunk.fileName} imports other modules, which inline code can't load`);
        }
        const script = chunk.code;
        let style;
        const inlined = new Set();
        // <img data-inline src="/assets/name-hash.svg" alt="..."> becomes the SVG itself,
        // named by its alt text as a <title>.
        const inlineSvg = (tag) => {
          const attr = (name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
          const src = attr("src")?.replace(/^\//, "");
          const alt = attr("alt");
          if (!src?.endsWith(".svg") || !bundle[src] || !alt) {
            this.error(`an <img data-inline> needs an SVG src and alt text: ${tag}`);
          }
          inlined.add(src);
          // Name the title after the source file, since a content hash can contain "-".
          const [name] = bundle[src].names ?? [];
          if (!name) this.error(`${src} has no source name to name its title after`);
          const id = `${name
            .split("/")
            .pop()
            .replace(/\.svg$/, "")}-title`;
          const className = attr("class");
          return Buffer.from(bundle[src].source)
            .toString()
            .replace(
              /^<svg\b([^>]*)>/,
              (_, rest) =>
                `<svg${className ? ` class="${className}"` : ""}${rest} role="img" aria-labelledby="${id}">` +
                `<title id="${id}">${alt}</title>`,
            );
        };
        for (const page of pages) {
          let html = String(page.source);
          const links = [
            ...html.matchAll(/[ \t]*<link rel="stylesheet"[^>]*href="\/([^"]+)"[^>]*>\n?/g),
          ];
          if (links.length !== 1)
            this.error(`${page.fileName} has ${links.length} stylesheets, not 1`);
          const css = bundle[links[0][1]]?.source;
          if (typeof css !== "string") this.error(`${page.fileName}: no stylesheet ${links[0][1]}`);
          if (style !== undefined && css !== style) this.error("the pages have different CSS");
          style = css;
          const tag = new RegExp(
            `[ \\t]*<script type="module"[^>]*src="/${chunk.fileName}"[^>]*></script>\\n?`,
          );
          if (!tag.test(html)) this.error(`${page.fileName} doesn't load ${chunk.fileName}`);
          if (/<\/(style|script)/i.test(css + script))
            this.error("inline code contains a closing tag");
          // Styles go last in <head>, after the share tags; the module script at the end of
          // <body>, where it reads best. Module scripts are deferred either way.
          html = html
            .replace(links[0][0], "")
            .replace(tag, "")
            .replace(/ data-claim="[^"]*"/g, "")
            .replace(/<img\b[^>]*\sdata-inline\b[^>]*>/g, inlineSvg)
            .replace("</head>", () => `<style>${css}</style>\n</head>`)
            .replace("</body>", () => `<script type="module">${script}</script>\n</body>`);
          if (/<link rel="stylesheet"|<script\b[^>]*\bsrc=/.test(html)) {
            this.error(`${page.fileName} still loads a stylesheet or script file`);
          }
          if (/data:/.test(html)) this.error(`${page.fileName} contains a data: URL`);
          if (/%VITE_\w+%/.test(html)) this.error(`${page.fileName} has an unfilled %VITE_...%`);
          const size = brotliCompressSync(html, {
            params: { [zlib.BROTLI_PARAM_QUALITY]: 11 },
          }).length;
          if (size > HTML_BUDGET) this.error(`${page.fileName} is ${size} bytes with brotli`);
          page.source = html;
        }
        for (const src of inlined) {
          if (pages.some((page) => String(page.source).includes(`/${src}`))) {
            this.error(`${src} is inlined but still referenced`);
          }
          delete bundle[src];
        }
        for (const file of files) {
          if (file.type === "chunk" || file.fileName.endsWith(".css")) delete bundle[file.fileName];
        }
        const headers = readFileSync(template, "utf8")
          .replace("{{script_hash}}", cspHash(script))
          .replace("{{style_hash}}", cspHash(style));
        this.emitFile({ type: "asset", fileName: "_headers", source: headers });
      },
    },
  };
}
