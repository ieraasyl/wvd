// Release guards for the site: which release the page describes, and whether it may
// replace the version that is live.
//
//   node scripts/release.mjs resolve [--live]
//     Picks the latest release and checks it: a v1.2.3 tag, published, not a prerelease,
//     immutable, Cargo.toml at the tag has the same version, and both archives and
//     SHA256SUMS are attached. With --live, it also refuses a version older than the one
//     at $SITE_ORIGIN/release.json. Appends RELEASE_TAG to $GITHUB_ENV and tag to
//     $GITHUB_OUTPUT when they are set.
//   node scripts/release.mjs guard <tag>
//     Check right before a deploy. Save the live tag and build run ID to
//     $GITHUB_OUTPUT for rollback. Both are empty before the first deploy.
//   node scripts/release.mjs current <tag>
//     Fails unless $SITE_ORIGIN/release.json shows <tag>, for the weekly check.
//   node scripts/release.mjs wait <tag> <run>
//     Wait up to 90 s for the exact build after a deploy or rollback. A site-only
//     change reuses the release tag, so the tag alone cannot identify the build.
//
// Needs GH_REPO, such as owner/name, and gh signed in (GH_TOKEN in CI) for resolve, and
// SITE_ORIGIN for --live, guard, current and wait.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
export const ASSETS = ["wvd-macos-arm64.tar.gz", "wvd-linux-x86_64.tar.gz", "SHA256SUMS"];

/** Compares two v1.2.3 tags numerically, like `sort -V`: negative, zero or positive. */
export function compareTags(a, b) {
  const [x, y] = [a, b].map((tag) => {
    const match = TAG.exec(tag);
    if (!match) throw new Error(`Release tags look like v1.2.3, not ${tag}`);
    return match.slice(1).map(Number);
  });
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The version in Cargo.toml's [package] table. */
export function cargoVersion(toml) {
  const table = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml);
  const version = table && /^version\s*=\s*"([^"]+)"\s*$/m.exec(table[1]);
  if (!version) throw new Error("Cargo.toml has no [package] version");
  return version[1];
}

/** Checks a GitHub release API response; returns its tag or throws. */
export function checkRelease(release, cargoToml) {
  const tag = release.tag_name;
  if (typeof tag !== "string" || !TAG.test(tag)) {
    throw new Error(`Release tags look like v1.2.3, not ${tag}`);
  }
  if (release.draft !== false || release.prerelease !== false) {
    throw new Error(`${tag} must be a published release, not a draft or prerelease.`);
  }
  // The page pins download links to this tag, so its assets must not change.
  if (release.immutable !== true) {
    throw new Error(`${tag} is not an immutable release, so its assets could change.`);
  }
  const version = cargoVersion(cargoToml);
  if (`v${version}` !== tag) {
    throw new Error(`Cargo.toml at ${tag} has version ${version}, which does not match the tag.`);
  }
  const names = new Set((release.assets ?? []).map((asset) => asset.name));
  const missing = ASSETS.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`${tag} is missing ${missing.join(", ")}.`);
  return tag;
}

/** A 404 means nothing is deployed yet. Older builds may have no run ID. */
export function liveBuild(status, body) {
  if (status === 404) return null;
  if (status !== 200) throw new Error(`release.json answered HTTP ${status}.`);
  let release;
  try {
    release = JSON.parse(body);
  } catch {
    throw new Error("release.json is not JSON.");
  }
  const { tag, run } = release ?? {};
  if (typeof tag !== "string" || !TAG.test(tag)) {
    throw new Error(`release.json has no v1.2.3 tag: ${tag}`);
  }
  if (run !== undefined && (!Number.isSafeInteger(run) || run <= 0)) {
    throw new Error("release.json has an invalid build run ID");
  }
  return { tag, run };
}

/** Throws if the live tag is newer than the one about to be deployed. */
export function checkNotOlder(tag, live) {
  if (live !== null && compareTags(tag, live) < 0) {
    throw new Error(`The site has ${live}, which is newer than ${tag}.`);
  }
}

/** Throws unless the live tag is the latest release. */
export function checkCurrent(latest, live) {
  if (live !== latest) {
    throw new Error(
      `The site has ${live ?? "nothing deployed"}, not the latest release ${latest}.`,
    );
  }
}

async function fetchLive(origin) {
  const response = await fetch(`${origin}/release.json`, {
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  return liveBuild(response.status, await response.text());
}

function siteOrigin() {
  const origin = (process.env.SITE_ORIGIN ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+$/.test(origin)) {
    throw new Error("SITE_ORIGIN must be set to an https:// origin, such as https://example.com");
  }
  return origin;
}

async function guard(tag, origin) {
  const build = await fetchLive(origin);
  const live = build?.tag ?? null;
  checkNotOlder(tag, live);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `live=${live ?? ""}\nlive_run=${build?.run ?? ""}\n`);
  }
  console.log(
    live ? `release: the site has ${live}; ${tag} may replace it` : "release: nothing live yet",
  );
}

async function resolve(withLive) {
  const repo = process.env.GH_REPO ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("GH_REPO must be set to owner/name");
  const latest = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/releases/latest`]));
  // Check the tag's shape before it reaches git.
  if (!TAG.test(latest.tag_name ?? "")) {
    throw new Error(`Release tags look like v1.2.3, not ${latest.tag_name}`);
  }
  const cargoToml = execFileSync("git", ["show", `refs/tags/${latest.tag_name}:Cargo.toml`], {
    encoding: "utf8",
  });
  const tag = checkRelease(latest, cargoToml);
  if (withLive) await guard(tag, siteOrigin());
  console.log(`release: ${tag}`);
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `RELEASE_TAG=${tag}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\n`);
}

export async function waitForBuild(tag, run, origin) {
  const expected = `${tag} (run ${run || "unknown"})`;
  const deadline = Date.now() + 90_000;
  let last;
  while (Date.now() < deadline) {
    try {
      const build = await fetchLive(origin);
      last = build ? `${build.tag} (run ${build.run ?? "unknown"})` : "nothing deployed";
      if (build?.tag === tag && String(build.run ?? "") === run) {
        console.log(`release: the site serves ${expected}`);
        return;
      }
    } catch (error) {
      last = error.message;
    }
    await new Promise((done) => setTimeout(done, 3_000));
  }
  throw new Error(`The site still answers ${last} instead of ${expected} after 90 s.`);
}

async function main([command, arg, run]) {
  if (command === "resolve" && (arg === undefined || arg === "--live")) {
    return resolve(arg === "--live");
  }
  if (TAG.test(arg ?? "")) {
    if (command === "guard") return guard(arg, siteOrigin());
    if (command === "wait" && run !== undefined && /^\d*$/.test(run)) {
      return waitForBuild(arg, run, siteOrigin());
    }
    if (command === "current") {
      checkCurrent(arg, (await fetchLive(siteOrigin()))?.tag ?? null);
      return console.log(`release: the site has the latest release, ${arg}`);
    }
  }
  throw new Error(
    "usage: release.mjs resolve [--live] | guard <tag> | current <tag> | wait <tag> <run>",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  });
}
