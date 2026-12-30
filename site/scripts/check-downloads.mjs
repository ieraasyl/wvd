// Checks that every download link in a release.json resolves, through redirects, to 200,
// and that the SHA256SUMS it links lists every archive. It sends no token, as a visitor
// wouldn't: github.com rejects release download links that carry one.
//
// Usage: node scripts/check-downloads.mjs <path or URL of release.json>
import { readFileSync } from "node:fs";
import { ASSETS } from "./release.mjs";

const source = process.argv[2];
if (!source) throw new Error("usage: check-downloads.mjs <path or URL of release.json>");

const get = (url, method = "GET") =>
  fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(30_000) });

const release = JSON.parse(
  source.startsWith("https://") ? await (await get(source)).text() : readFileSync(source, "utf8"),
);
const sumsUrl = release.downloads.find((url) => url.endsWith("/SHA256SUMS"));
const archives = release.downloads.filter((url) => url !== sumsUrl);
// A rollback may serve an older page with extra archives. Check those links too.
for (const file of ASSETS) {
  if (!release.downloads.some((url) => url.endsWith(`/${file}`))) {
    throw new Error(`release.json is missing ${file}`);
  }
}

let ok = true;
for (const url of release.downloads) {
  const { status } = await get(url, "HEAD");
  console.log(`${status} ${url}`);
  if (status !== 200) ok = false;
}
const sums = await (await get(sumsUrl)).text();
for (const url of archives) {
  const name = url.slice(url.lastIndexOf("/") + 1);
  if (!sums.split("\n").some((line) => line.endsWith(` ${name}`))) {
    console.log(`SHA256SUMS lacks ${name}`);
    ok = false;
  }
}
process.exitCode = ok ? 0 : 1;
