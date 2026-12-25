/**
 * Direct-path latest.json gate: skip feed while GitHub release is draft.
 * Run: node --test deploy/scripts/sync-release-cdn.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RELEASES_REPO, buildDesktopLatestJson } from "../../apps/website/functions/_lib/downloadsCdn.mjs";
import {
  collectDesktopNames,
  githubTagForRail,
  inspectGithubReleaseForFeed,
  runDirectRailSync,
  sameVersionFilename,
} from "./sync-release-cdn.mjs";

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function tagUrl(tag) {
  return `https://api.github.com/repos/${RELEASES_REPO}/releases/tags/${encodeURIComponent(tag)}`;
}

function trackDirectIo() {
  /** @type {object[]} */
  const uploads = [];
  /** @type {object[]} */
  const feeds = [];
  /** @type {object[]} */
  const prunes = [];
  /** @type {string[]} */
  const warnings = [];
  return {
    uploads,
    feeds,
    prunes,
    warnings,
    deps: {
      uploadDesktop: (version, desktopDir, channel) => {
        uploads.push({ rail: "desktop", version, desktopDir, channel });
        return {
          present: [`AgentCore-${version}-win-x64.exe`],
          hasWin: true,
          hasMac: false,
          winName: `AgentCore-${version}-win-x64.exe`,
          macName: "",
        };
      },
      writeDesktopFeed: async (version, flags, channel) => {
        feeds.push({ rail: "desktop", version, flags, channel });
      },
      uploadAndroid: (version, androidPath) => {
        uploads.push({ rail: "android", version, androidPath });
        return { name: `AgentCore-${version}-android.apk` };
      },
      writeAndroidFeed: async (version, name) => {
        feeds.push({ rail: "android", version, name });
      },
      pruneDesktop: (version, channel) => {
        prunes.push({ rail: "desktop", version, channel });
      },
      pruneAndroid: (version) => {
        prunes.push({ rail: "android", version });
      },
      warn: (msg) => warnings.push(String(msg)),
    },
  };
}

describe("sameVersionFilename", () => {
  it("keeps a filename only when it belongs to the feed version", () => {
    assert.equal(
      sameVersionFilename("AgentCore-0.9.27-mac-arm64.dmg", "0.9.27"),
      "AgentCore-0.9.27-mac-arm64.dmg",
    );
    assert.equal(
      sameVersionFilename("AgentCore-0.9.26-mac-arm64.dmg", "0.9.27"),
      "",
    );
  });
});

describe("githubTagForRail", () => {
  it("uses v* for desktop and android-v* for android", () => {
    assert.equal(githubTagForRail("desktop", "0.9.4"), "v0.9.4");
    assert.equal(githubTagForRail("android", "0.4.7"), "android-v0.4.7");
  });
});

describe("inspectGithubReleaseForFeed", () => {
  it("treats public-API 404 as unpublished (typical draft)", async () => {
    /** @type {string[]} */
    const urls = [];
    const result = await inspectGithubReleaseForFeed("android", "0.4.7", {
      fetchImpl: async (url) => {
        urls.push(String(url));
        return jsonResponse(404, { message: "Not Found" });
      },
    });
    assert.deepEqual(urls, [tagUrl("android-v0.4.7")]);
    assert.equal(result.published, false);
    assert.equal(result.reason, "not-found");
    assert.equal(result.tag, "android-v0.4.7");
  });

  it("treats draft:true as unpublished", async () => {
    const result = await inspectGithubReleaseForFeed("desktop", "0.9.4", {
      fetchImpl: async () =>
        jsonResponse(200, { draft: true, tag_name: "v0.9.4" }),
    });
    assert.equal(result.published, false);
    assert.equal(result.reason, "draft");
  });

  it("treats non-draft as published", async () => {
    const result = await inspectGithubReleaseForFeed("android", "0.4.7", {
      fetchImpl: async () =>
        jsonResponse(200, { draft: false, tag_name: "android-v0.4.7" }),
    });
    assert.equal(result.published, true);
    assert.equal(result.reason, "published");
  });

  it("does not throw when GitHub is unreachable", async () => {
    const result = await inspectGithubReleaseForFeed("desktop", "0.9.4", {
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(result.published, false);
    assert.equal(result.reason, "error");
  });
});

describe("runDirectRailSync android", () => {
  it("draft: uploads APK but skips latest.json", async () => {
    const io = trackDirectIo();
    const result = await runDirectRailSync({
      rail: "android",
      version: "0.4.7",
      androidPath: "C:\\fake\\AgentCore-0.4.7-android.apk",
      fetchImpl: async () => jsonResponse(404, { message: "Not Found" }),
      ...io.deps,
    });
    assert.equal(result.writeFeed, false);
    assert.equal(io.uploads.length, 1);
    assert.equal(io.uploads[0].rail, "android");
    assert.equal(io.uploads[0].version, "0.4.7");
    assert.deepEqual(io.feeds, []);
    assert.equal(io.prunes.length, 1);
    assert.match(io.warnings[0], /android-v0\.4\.7/);
    assert.match(io.warnings[0], /skipped latest\.json/);
    assert.match(io.warnings[0], /sync:release-cdn --from-github/);
  });

  it("published: uploads APK and writes latest.json", async () => {
    const io = trackDirectIo();
    const result = await runDirectRailSync({
      rail: "android",
      version: "0.4.7",
      androidPath: "C:\\fake\\AgentCore-0.4.7-android.apk",
      fetchImpl: async () =>
        jsonResponse(200, { draft: false, tag_name: "android-v0.4.7" }),
      ...io.deps,
    });
    assert.equal(result.writeFeed, true);
    assert.equal(io.uploads.length, 1);
    assert.deepEqual(io.feeds, [
      {
        rail: "android",
        version: "0.4.7",
        name: "AgentCore-0.4.7-android.apk",
      },
    ]);
    assert.deepEqual(io.warnings, []);
  });
});

describe("runDirectRailSync desktop", () => {
  it("draft: uploads artifacts but skips latest.json", async () => {
    const io = trackDirectIo();
    const result = await runDirectRailSync({
      rail: "desktop",
      version: "0.9.4",
      channel: "stable",
      desktopDir: "C:\\fake\\release",
      fetchImpl: async () =>
        jsonResponse(200, { draft: true, tag_name: "v0.9.4" }),
      ...io.deps,
    });
    assert.equal(result.writeFeed, false);
    assert.equal(io.uploads.length, 1);
    assert.equal(io.uploads[0].rail, "desktop");
    assert.equal(io.uploads[0].version, "0.9.4");
    assert.deepEqual(io.feeds, []);
    assert.equal(io.prunes.length, 1);
    assert.match(io.warnings[0], /v0\.9\.4/);
    assert.match(io.warnings[0], /skipped latest\.json/);
    assert.match(io.warnings[0], /sync:release-cdn --from-github/);
  });

  it("published: uploads artifacts and writes latest.json", async () => {
    const io = trackDirectIo();
    const result = await runDirectRailSync({
      rail: "desktop",
      version: "0.9.4",
      channel: "stable",
      desktopDir: "C:\\fake\\release",
      fetchImpl: async () =>
        jsonResponse(200, { draft: false, tag_name: "v0.9.4" }),
      ...io.deps,
    });
    assert.equal(result.writeFeed, true);
    assert.equal(io.uploads.length, 1);
    assert.equal(io.feeds.length, 1);
    assert.equal(io.feeds[0].rail, "desktop");
    assert.equal(io.feeds[0].version, "0.9.4");
    assert.deepEqual(io.warnings, []);
  });

  it("collectDesktopNames reads win sha512 from the local latest.yml", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "ac-sync-test-"));
    try {
      writeFileSync(
        join(dir, "latest.yml"),
        [
          "version: 0.9.4",
          "files:",
          "  - url: AgentCore-0.9.4-win-x64.exe",
          "    sha512: real-win-hash",
          "path: AgentCore-0.9.4-win-x64.exe",
          "sha512: real-win-hash",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(join(dir, "AgentCore-0.9.4-win-x64.exe"), "x", "utf8");
      const flags = collectDesktopNames("0.9.4", dir);
      assert.equal(flags.hasWin, true);
      assert.equal(flags.winSha512, "real-win-hash");
      assert.equal(flags.macSha512, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("buildDesktopLatestJson carries win/mac sha512 and omits them when absent", async () => {
    assert.deepEqual(
      buildDesktopLatestJson({
        version: "0.9.4",
        winFilename: "AgentCore-0.9.4-win-x64.exe",
        winSha512: "real-win-hash",
        macFilename: "AgentCore-0.9.4-mac-arm64.dmg",
        macSha512: "real-mac-hash",
      }).winSha512,
      "real-win-hash",
    );
    assert.equal(
      buildDesktopLatestJson({
        version: "0.9.4",
        winFilename: "AgentCore-0.9.4-win-x64.exe",
      }).winSha512,
      undefined,
    );
    assert.equal(
      buildDesktopLatestJson({
        version: "0.9.4",
        winFilename: "AgentCore-0.9.4-win-x64.exe",
        macFilename: "AgentCore-0.9.4-mac-arm64.dmg",
      }).macSha512,
      undefined,
    );
  });
});
