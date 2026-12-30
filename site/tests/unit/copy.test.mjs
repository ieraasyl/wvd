// Copy accuracy: every claim on the page is backed by a source anchor, commands match the
// README, release data agrees, and the page avoids claims wvd can't make.
import { describe, expect, test } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { repo, site, read, readDist, pageText, withoutTestModules } from "../helpers.mjs";

const claims = JSON.parse(read(join(site, "claims.json")));
const template = read(join(site, "index.html"));

describe("claims", () => {
  test("every anchor appears in its file", () => {
    for (const [id, sources] of Object.entries(claims)) {
      for (const { file, anchor } of sources) {
        expect(read(join(repo, file)), `${id}: ${file}`).toContain(anchor);
      }
    }
  });

  test("every data-claim has a source, and every source is used", () => {
    const used = new Set(
      [...template.matchAll(/data-claim="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)),
    );
    expect([...used].sort()).toEqual(Object.keys(claims).sort());
  });

  test("the built page carries no data-claim attributes", () => {
    expect(readDist("index.html")).not.toContain("data-claim");
  });
});

describe("commands", () => {
  const commands = [
    "brew install ieraasyl/tap/wvd",
    "brew upgrade wvd",
    "cargo install wvd --locked",
    "uname -m",
    'mkdir -p "$HOME/.local/bin"',
    'install -m 755 wvd "$HOME/.local/bin/wvd"',
  ];
  const decode = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&");

  test("each command is on the page in code and in the README verbatim", () => {
    const html = readDist("index.html");
    const code = [...html.matchAll(/<code\b[^>]*>([\s\S]*?)<\/code>/g)].flatMap((m) =>
      decode(m[1]).split("\n"),
    );
    const readme = read(join(repo, "README.md"));
    for (const command of commands) {
      expect(code, command).toContain(command);
      expect(readme, command).toContain(command);
    }
  });

  test("every line of every command block is in the README", () => {
    const readme = read(join(repo, "README.md"));
    for (const [, block] of readDist("index.html").matchAll(
      /<pre><code\b[^>]*>([\s\S]*?)<\/code><\/pre>/g,
    )) {
      for (const line of decode(block).split("\n")) expect(readme, line).toContain(line);
    }
  });

  test("the hero install command is exactly the Homebrew command", () => {
    const hero = readDist("index.html").match(/<code id="cmd-hero">([^<]*)<\/code>/)[1];
    expect(hero).toBe("brew install ieraasyl/tap/wvd");
  });
});

describe("release data", () => {
  const release = JSON.parse(readDist("release.json"));
  const html = readDist("index.html");

  test("the page, release.json and Cargo.toml at the tag agree on the version", () => {
    expect(release.tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(release.version).toBe(release.tag.slice(1));
    const text = pageText(html);
    for (const phrase of [
      `Latest release ${release.tag}.`,
      `captured from the ${release.tag} release`,
      `Download (${release.tag})`,
      `wvd ${release.tag}.`,
    ]) {
      expect(text).toContain(phrase);
    }
    for (const [, version] of text.matchAll(/\bv(\d+\.\d+\.\d+)\b/g)) {
      expect(version).toBe(release.version);
    }
    const cargo = execFileSync("git", ["show", `${release.tag}:Cargo.toml`], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(cargo).toMatch(
      new RegExp(`^version = "${release.version.replace(/\./g, "\\.")}"$`, "m"),
    );
  });

  test("every release URL uses the tag", () => {
    const urls = [...html.matchAll(/https:\/\/github\.com\/ieraasyl\/wvd\/releases\/[^"]+/g)].map(
      (m) => m[0],
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toMatch(new RegExp(`/releases/(download|tag)/${release.tag}(/|$)`));
    }
    for (const url of release.downloads) expect(html).toContain(`href="${url}"`);
  });

  test("the site and Homebrew cover exactly the platforms the release builds", () => {
    const matrix = (name) => {
      const workflow = read(join(repo, ".github/workflows", `${name}.yml`));
      return [...workflow.matchAll(/^\s*- platform: (\S+)$/gm)].map((m) => m[1]).sort();
    };
    const platforms = matrix("release");
    expect(matrix("homebrew")).toEqual(platforms);
    expect(release.downloads.map((url) => url.split("/").at(-1)).sort()).toEqual([
      "SHA256SUMS",
      ...platforms.map((platform) => `wvd-${platform}.tar.gz`),
    ]);
    const archives = [...html.matchAll(/>wvd-([a-z0-9_-]+)\.tar\.gz</g)].map((m) => m[1]).sort();
    expect(archives).toEqual(platforms);
  });
});

describe("no network code (C16)", () => {
  test("Cargo.lock has no HTTP, TLS or async networking crates", () => {
    const lock = read(join(repo, "Cargo.lock"));
    const names = [...lock.matchAll(/^name = "([^"]+)"$/gm)].map((m) => m[1]);
    for (const crate of [
      "reqwest",
      "hyper",
      "ureq",
      "curl",
      "isahc",
      "attohttpc",
      "h2",
      "rustls",
      "native-tls",
      "openssl",
      "tokio",
    ]) {
      expect(names, crate).not.toContain(crate);
    }
  });

  test("src/ opens no sockets outside tests", () => {
    const dir = join(repo, "src");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".rs"))) {
      const code = withoutTestModules(read(join(dir, file)));
      expect(code, file).not.toMatch(/\b(TcpStream|UdpSocket|TcpListener|ToSocketAddrs)\b/);
    }
  });
});

describe("wording", () => {
  for (const page of ["index.html", "404.html"]) {
    test(`${page} makes no forbidden claims and uses no em dash, en dash or middle dot`, () => {
      const text = pageText(readDist(page));
      for (const pattern of [
        /windows/i,
        /offline/i,
        /plays? (in|inside) (your|the) terminal/i,
        /one (key|keypress|keystroke)/i,
        /[\u2013\u2014\u00b7]/,
      ]) {
        expect(text, String(pattern)).not.toMatch(pattern);
      }
    });
  }
});

describe("frames", () => {
  const demo = JSON.parse(read(join(site, "demo", "frames.json")));
  const library = read(join(site, "demo", "library.txt"));
  // Titles of the sample shows and films, from their folder and file names.
  const titles = new Set(
    library
      .split("\n")
      .filter(Boolean)
      .flatMap((path) => {
        const [top, ...rest] = path.split("/");
        return top === "Films" ? [rest.at(-1).replace(/ \(\d{4}\)\.\w+$/, "")] : [top];
      }),
  );

  test("the sample titles are the four invented ones", () => {
    expect([...titles].sort()).toEqual([
      "Hoshizora Relay",
      "Lantern Harbor",
      "Paper Moonlight",
      "The Quiet Orbit",
    ]);
  });

  for (const frame of demo.frames) {
    test(`every number and title in the ${frame.name} alt text is a required string`, () => {
      const required = frame.require.join("\n");
      for (const title of titles) {
        if (frame.alt.includes(title)) expect(required, title).toContain(title);
      }
      for (const [number] of frame.alt.matchAll(/\d+(?:[:.]\d+)*/g)) {
        expect(required, number).toContain(number);
      }
    });
  }

  test("the page uses the alt texts from frames.json", () => {
    const html = readDist("index.html");
    const decode = (text) =>
      text
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
    const hero = demo.frames.find((f) => f.name === "hero");
    expect(decode(html.match(/<title id="hero-title">([^<]*)<\/title>/)[1])).toBe(hero.alt);
    const alts = [...html.matchAll(/<img\b[^>]*\salt=(?:"([^"]*)"|'([^']*)')/g)].map((m) =>
      decode(m[1] ?? m[2]),
    );
    expect(alts).toEqual(demo.frames.filter((f) => f.name !== "hero").map((f) => f.alt));
  });
});
