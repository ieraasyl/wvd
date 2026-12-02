// List the copy claims whose source files a branch changes, as Markdown for a CI job
// summary, so a reviewer rereads those sentences. An anchor that still matches doesn't
// prove the sentence is still true.
//
// Usage: node scripts/claims-summary.mjs <base ref>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.argv[2];
if (!base) throw new Error("usage: claims-summary.mjs <base ref>");

const changed = new Set(
  execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { cwd: site, encoding: "utf8" })
    .split("\n")
    .filter(Boolean),
);
const claims = JSON.parse(readFileSync(join(site, "claims.json"), "utf8"));
const affected = Object.entries(claims).filter(([, sources]) =>
  sources.some(({ file }) => changed.has(file)),
);

console.log("## Homepage claims to reread\n");
if (!affected.length) {
  console.log("This change touches none of the files the homepage copy cites.");
} else {
  console.log(
    "These claims cite a file this change touches. Check the page still says what is true.\n",
  );
  console.log("| Claim | File | Anchor |\n| --- | --- | --- |");
  for (const [id, sources] of affected) {
    for (const { file, anchor } of sources.filter((s) => changed.has(s.file))) {
      console.log(`| ${id} | \`${file}\` | \`${anchor.replace(/\|/g, "\\|")}\` |`);
    }
  }
}
