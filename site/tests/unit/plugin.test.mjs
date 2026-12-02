// The inline-csp plugin's guards: a build whose CSS or JS can't be inlined under one pair of
// hashes must fail, and a well-formed one must pass.
import { describe, expect, test } from "vite-plus/test";
import { build } from "vite-plus";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import inlineCsp from "../../plugins/inline-csp.js";
import { site } from "../helpers.mjs";

/** Build a throwaway project made of `files`, with the site's settings and plugin. */
async function buildFixture(files) {
  const root = mkdtempSync(join(tmpdir(), "inline-csp-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        write: false,
        modulePreload: { polyfill: false },
        assetsInlineLimit: 0,
      },
      plugins: [inlineCsp({ template: join(site, "headers.template") })],
    });
    return (Array.isArray(result) ? result[0] : result).output;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const page = (head = "", body = "") =>
  `<!doctype html><html lang="en"><head><title>t</title>` +
  `<link rel="stylesheet" href="./a.css">${head}</head>` +
  `<body><p>t</p>${body}<script type="module" src="./a.js"></script></body></html>`;
const base = {
  "a.css": "p { color: green }",
  "a.js": "document.title = 'ok';",
  "frame.svg":
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
};

describe("inline-csp", () => {
  test("a page with one stylesheet and one script builds, with both inlined and hashed", async () => {
    const output = await buildFixture({
      ...base,
      "index.html": page(
        "",
        '<img data-inline src="./frame.svg" alt="A frame" width="10" height="10">',
      ),
    });
    const names = output.map((f) => f.fileName).sort();
    expect(names).toEqual(["_headers", "index.html"]);
    const html = output.find((f) => f.fileName === "index.html").source;
    expect(html).toMatch(/<style>p\{color:green\}\s*<\/style>/);
    expect(html).toContain('<script type="module">');
    expect(html).toContain(
      'role="img" aria-labelledby="frame-title"><title id="frame-title">A frame</title>',
    );
    const headers = output.find((f) => f.fileName === "_headers").source;
    expect(headers).toMatch(
      /script-src 'sha256-[A-Za-z0-9+/=]+'; style-src 'sha256-[A-Za-z0-9+/=]+'/,
    );
  });

  // Vite merges a second bundled stylesheet into the first, which inlines fine. One it
  // can't bundle, such as a file from public/, would stay a separate request.
  test("a second stylesheet that can't be inlined fails the build", async () => {
    await expect(
      buildFixture({ ...base, "index.html": page('<link rel="stylesheet" href="/b.css">') }),
    ).rejects.toThrow(/stylesheet/);
  });

  test("a script that imports another module fails the build", async () => {
    await expect(
      buildFixture({
        ...base,
        "a.js": "import('./b.js');",
        "b.js": "export const b = 1;",
        "index.html": page(),
      }),
    ).rejects.toThrow(/chunk|imports/);
  });

  test("a data: URL fails the build", async () => {
    await expect(
      buildFixture({
        ...base,
        "index.html": page("", '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="x">'),
      }),
    ).rejects.toThrow(/data: URL/);
  });
});
