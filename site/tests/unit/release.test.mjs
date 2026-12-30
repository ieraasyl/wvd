// Release guards: the release the page describes must be published, final and complete,
// and must never replace a newer version that is live. The fixtures are the GitHub API's
// responses for v0.5.1 (immutable) and v0.4.0 (published before immutable releases),
// trimmed to the fields the script reads.
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { join } from "node:path";
import { site, read } from "../helpers.mjs";
import {
  ASSETS,
  cargoVersion,
  checkCurrent,
  checkNotOlder,
  checkRelease,
  compareTags,
  liveBuild,
  waitForBuild,
} from "../../scripts/release.mjs";

const fixture = (tag) => JSON.parse(read(join(site, "tests/unit/fixtures", `release-${tag}.json`)));
const cargo = (version) =>
  `[package]\nname = "wvd"\nversion = "${version}"\n\n[dependencies]\nserde = { version = "1.0.0" }\n`;
const latest = fixture("v0.5.1");

describe("checkRelease", () => {
  test("accepts a published, immutable, complete release", () => {
    expect(checkRelease(latest, cargo("0.5.1"))).toBe("v0.5.1");
  });

  test("rejects a draft", () => {
    expect(() => checkRelease({ ...latest, draft: true }, cargo("0.5.1"))).toThrow(/draft/);
  });

  test("rejects a prerelease", () => {
    expect(() => checkRelease({ ...latest, prerelease: true }, cargo("0.5.1"))).toThrow(
      /prerelease/,
    );
  });

  test("rejects a release that isn't immutable", () => {
    expect(() => checkRelease(fixture("v0.4.0"), cargo("0.4.0"))).toThrow(/immutable/);
  });

  test("rejects a tag that doesn't match Cargo.toml", () => {
    expect(() => checkRelease(latest, cargo("0.5.0"))).toThrow(/does not match/);
  });

  test("rejects a tag that isn't v1.2.3", () => {
    expect(() => checkRelease({ ...latest, tag_name: "v0.5.1-rc.1" }, cargo("0.5.1"))).toThrow(
      /v1\.2\.3/,
    );
  });

  test.each(ASSETS)("rejects a release missing %s", (name) => {
    const assets = latest.assets.filter((asset) => asset.name !== name);
    expect(() => checkRelease({ ...latest, assets }, cargo("0.5.1"))).toThrow(name);
  });
});

describe("cargoVersion", () => {
  test("reads [package] and ignores versions in other tables", () => {
    expect(cargoVersion(cargo("1.2.3"))).toBe("1.2.3");
    expect(() => cargoVersion('[dependencies]\nversion = "1.0.0"\n')).toThrow();
  });
});

describe("live version", () => {
  test("compares numerically, like sort -V", () => {
    expect(compareTags("v0.10.0", "v0.9.9")).toBeGreaterThan(0);
    expect(compareTags("v1.0.0", "v1.0.0")).toBe(0);
    expect(compareTags("v0.5.1", "v0.5.10")).toBeLessThan(0);
  });

  test("a 404 means nothing is deployed yet", () => {
    expect(liveBuild(404, "error code: 1042")).toBeNull();
    expect(() => checkNotOlder("v0.5.1", null)).not.toThrow();
  });

  test("any other failure stops the deploy", () => {
    expect(() => liveBuild(500, "")).toThrow(/500/);
    expect(() => liveBuild(200, "<html>")).toThrow(/JSON/);
    expect(() => liveBuild(200, '{"tag":"latest"}')).toThrow(/tag/);
  });

  test("the same version may be deployed again", () => {
    expect(() => checkNotOlder("v0.5.1", liveBuild(200, '{"tag":"v0.5.1"}').tag)).not.toThrow();
  });

  test("a newer version may replace an older one", () => {
    expect(() => checkNotOlder("v0.10.0", "v0.9.0")).not.toThrow();
  });

  test("a version older than production's release.json is refused", () => {
    expect(() => checkNotOlder("v0.5.0", liveBuild(200, '{"tag":"v0.5.1"}').tag)).toThrow(/newer/);
    expect(() => checkNotOlder("v0.9.0", "v0.10.0")).toThrow(/newer/);
  });
});

describe("deployment readiness", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("rejects an invalid run ID before writing workflow outputs", () => {
    expect(() => liveBuild(200, '{"tag":"v0.6.0","run":"bad"}')).toThrow(/run ID/);
  });

  test.each([
    ["deploy", 101, 102],
    ["rollback", 102, 101],
  ])("waits for the right build of the same tag on %s", async (_, stale, expected) => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ tag: "v0.6.0", run: stale }))
      .mockResolvedValueOnce(Response.json({ tag: "v0.6.0", run: expected }));
    vi.stubGlobal("fetch", fetch);
    const ready = waitForBuild("v0.6.0", String(expected), "https://example.com");
    await vi.advanceTimersByTimeAsync(3000);
    await ready;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("fails if the requested build never arrives", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async () => Response.json({ tag: "v0.6.0", run: 101 }));
    const failure = expect(waitForBuild("v0.6.0", "102", "https://example.com")).rejects.toThrow(
      /101.*102.*90 s/,
    );
    await vi.advanceTimersByTimeAsync(90_000);
    await failure;
  });
});

describe("weekly check", () => {
  test("passes when production has the latest release", () => {
    expect(() => checkCurrent("v0.5.1", liveBuild(200, '{"tag":"v0.5.1"}').tag)).not.toThrow();
  });

  test("fails when production is behind, or has nothing deployed", () => {
    expect(() => checkCurrent("v0.6.0", "v0.5.1")).toThrow(/latest release v0\.6\.0/);
    expect(() => checkCurrent("v0.5.1", null)).toThrow(/nothing deployed/);
  });
});
