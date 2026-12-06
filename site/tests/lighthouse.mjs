// Lighthouse CI, mobile then desktop, against SITE_URL or a local `wrangler dev` serving
// dist/. Each run collects three reports and asserts lighthouserc.json on them, then moves
// them and the assertion results to .lighthouseci/mobile or .lighthouseci/desktop, so neither
// preset overwrites the other. lhci reads and clears only the top level of .lighthouseci.
//
// Before the first run it requests / and waits for a 200: the first Lighthouse run against
// a just-started wrangler dev measures its startup, not the page.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { site, siteUrl } from "./helpers.mjs";

const local = !process.env.SITE_URL;
let server;

async function warmUp(url) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).status === 200) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${url} didn't answer 200 within 60 s`);
}

const reports = join(site, ".lighthouseci");

// Moves the files lhci left at the top level into a folder for the preset.
function keep(name) {
  const folder = join(reports, name);
  mkdirSync(folder, { recursive: true });
  for (const entry of readdirSync(reports, { withFileTypes: true })) {
    if (entry.isFile()) renameSync(join(reports, entry.name), join(folder, entry.name));
  }
}

function lhci(...args) {
  const result = spawnSync("pnpm", ["exec", "lhci", ...args], { cwd: site, stdio: "inherit" });
  return result.status === 0;
}

try {
  if (local) {
    server = spawn("pnpm", ["exec", "wrangler", "dev", "--port", "8787", "--ip", "127.0.0.1"], {
      cwd: site,
      stdio: "ignore",
      detached: true,
    });
  }
  await warmUp(`${siteUrl}/`);
  rmSync(reports, { recursive: true, force: true });
  let ok = true;
  for (const [name, preset] of [
    ["mobile", []],
    ["desktop", ["--settings.preset=desktop"]],
  ]) {
    console.log(`lighthouse: ${name}`);
    // CHROME_PATH picks the browser, such as the runner's Google Chrome in CI.
    const chrome = process.env.CHROME_PATH ? [`--chromePath=${process.env.CHROME_PATH}`] : [];
    ok = lhci("collect", `--url=${siteUrl}/`, ...chrome, ...preset) && lhci("assert") && ok;
    // Also after a failure, when the reports matter most.
    keep(name);
  }
  process.exitCode = ok ? 0 : 1;
} finally {
  // wrangler dev runs workerd as a child, so stop the whole process group.
  if (server) process.kill(-server.pid);
}
