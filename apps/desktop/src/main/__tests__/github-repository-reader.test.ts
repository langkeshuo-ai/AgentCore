/**
 * [INPUT]: Synthetic gh runner replies, no CLI execution or credentials.
 * [OUTPUT]: Read boundary tests for validation, pinning, decoding, limits and empty repositories.
 * [POS]: Repository reader contract tests, independent of Electron.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { describe, expect, it, vi } from "vitest";
import {
  readGitHubRepository,
  readGitHubRepositoryCommits,
} from "../github-repository-reader";
const ref = "a".repeat(40);
const request = { repository: "fixture-owner/project", path: "", ref };
const textReply = (text: string, extra = {}) =>
  JSON.stringify({
    type: "file",
    path: "file.txt",
    size: Buffer.byteLength(text),
    encoding: "base64",
    content: Buffer.from(text).toString("base64"),
    ...extra,
  });

describe("GitHub repository read boundary", () => {
  it.each([
    { repository: "-option/project", path: "../outside" },
    { repository: "owner/project/extra", path: "" },
    { repository: "owner/project", path: "a/../b" },
    { repository: "owner/project", path: "/absolute" },
    { repository: "owner/project", path: "a" + String.fromCharCode(92) + "b" },
    { repository: "owner/project", path: "a" + String.fromCharCode(0) },
    { repository: "owner/project", path: "", ref: "main?ref=other" },
  ])("rejects malformed requests before CLI access: %j", async (input) => {
    const run = vi.fn();
    expect(await readGitHubRepository(input, run)).toMatchObject({
      ok: false,
      code: "INVALID_REQUEST",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("resolves HEAD once, uses explicit GET and the immutable commit for directory reads", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(ref)
      .mockResolvedValueOnce(
        JSON.stringify([{ type: "dir", name: "docs", path: "docs", size: 0 }]),
      );
    expect(
      await readGitHubRepository(
        { repository: request.repository, path: "" },
        run,
      ),
    ).toEqual({
      ok: true,
      data: {
        ref,
        content: {
          kind: "dir",
          entries: [{ name: "docs", path: "docs", isDir: true, sizeBytes: 0 }],
          truncated: false,
        },
      },
    });
    expect(run.mock.calls[0][0]).toEqual([
      "api",
      "--method",
      "GET",
      "repos/fixture-owner/project/commits/HEAD",
      "--jq",
      ".sha",
    ]);
    expect(run.mock.calls[1][0]).toEqual([
      "api",
      "--method",
      "GET",
      `repos/fixture-owner/project/contents/?ref=${ref}`,
    ]);
  });

  it("encodes paths as path segments instead of options or query parameters", async () => {
    const path = "docs/a?#.txt";
    const run = vi.fn().mockResolvedValue(textReply("hello", { path }));
    expect(await readGitHubRepository({ ...request, path }, run)).toMatchObject(
      { ok: true, data: { content: { kind: "text", text: "hello" } } },
    );
    expect(run.mock.calls[0][0][3]).toBe(
      `repos/fixture-owner/project/contents/docs/a%3F%23.txt?ref=${ref}`,
    );
  });

  it("decodes UTF-8 and preserves empty text", async () => {
    for (const text of ["", "标题" + String.fromCharCode(10) + "hello"]) {
      const run = vi.fn().mockResolvedValue(textReply(text));
      expect(
        await readGitHubRepository({ ...request, path: "file.txt" }, run),
      ).toMatchObject({
        ok: true,
        data: { content: { kind: "text", text, truncated: false } },
      });
    }
  });

  it("does not render NUL or invalid UTF-8 as text", async () => {
    for (const bytes of [Buffer.from([0, 1]), Buffer.from([255])]) {
      const run = vi.fn().mockResolvedValue(
        textReply("", {
          size: bytes.length,
          content: bytes.toString("base64"),
        }),
      );
      expect(
        await readGitHubRepository({ ...request, path: "file.txt" }, run),
      ).toMatchObject({ ok: true, data: { content: { kind: "binary" } } });
    }
  });

  it("bounds large files and reports incomplete base64 instead of silent truncation", async () => {
    const run = vi
      .fn()
      .mockResolvedValue(textReply("", { size: 1024 * 1024 + 1 }));
    expect(
      await readGitHubRepository({ ...request, path: "file.txt" }, run),
    ).toMatchObject({ ok: true, data: { content: { kind: "too-large" } } });
    run.mockResolvedValue(textReply("hello", { size: 20 }));
    await expect(
      readGitHubRepository({ ...request, path: "file.txt" }, run),
    ).rejects.toThrow("Incomplete file content");
  });

  it("does not follow symlink download URLs or submodule endpoints", async () => {
    const run = vi.fn().mockResolvedValue(
      textReply("", {
        type: "symlink",
        target: "/private/local",
        download_url: "https://untrusted.test",
      }),
    );
    expect(
      await readGitHubRepository({ ...request, path: "file.txt" }, run),
    ).toMatchObject({ ok: true, data: { content: { kind: "binary" } } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reads bounded recent commits and maps only allowlisted fields", async () => {
    const sha = "b".repeat(40);
    const run = vi.fn().mockResolvedValue(
      JSON.stringify([
        {
          sha,
          html_url: "https://github.com/fixture-owner/project/commit/" + sha,
          commit: {
            message: "Fix repository view\nbody",
            author: { name: "FixtureAuthor", date: "2026-12-20T10:00:00Z" },
          },
          author: { login: "private-extra" },
        },
      ]),
    );
    expect(
      await readGitHubRepositoryCommits(
        { repository: "fixture-owner/project", limit: 5 },
        run,
      ),
    ).toEqual({
      ok: true,
      data: [
        {
          sha,
          message: "Fix repository view\nbody",
          authorName: "FixtureAuthor",
          authoredAt: "2026-12-20T10:00:00Z",
          url: "https://github.com/fixture-owner/project/commit/" + sha,
        },
      ],
    });
    expect(run.mock.calls[0][0]).toEqual([
      "api",
      "--method",
      "GET",
      "repos/fixture-owner/project/commits?per_page=5",
    ]);
  });

  it("rejects invalid commit requests and treats an empty repository as no commits", async () => {
    const run = vi.fn();
    expect(
      await readGitHubRepositoryCommits(
        { repository: "owner/project", limit: 0 },
        run,
      ),
    ).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
    expect(run).not.toHaveBeenCalled();
    run.mockRejectedValue(
      Object.assign(new Error("empty"), { code: "EMPTY_REPOSITORY" }),
    );
    expect(
      await readGitHubRepositoryCommits({ repository: "owner/project" }, run),
    ).toEqual({ ok: true, data: [] });
  });

  it("an empty repository is empty only for the recognized empty-repository error", async () => {
    const run = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("empty"), { code: "EMPTY_REPOSITORY" }),
      );
    expect(
      await readGitHubRepository(
        { repository: request.repository, path: "" },
        run,
      ),
    ).toEqual({
      ok: true,
      data: {
        ref: null,
        content: { kind: "dir", entries: [], truncated: false },
      },
    });
    run.mockRejectedValue(new Error("network failure"));
    await expect(
      readGitHubRepository({ repository: request.repository, path: "" }, run),
    ).rejects.toThrow("network failure");
  });

  it("rejects cross-directory entries and marks 1000-item listings as bounded", async () => {
    const run = vi
      .fn()
      .mockResolvedValue(
        JSON.stringify([
          { type: "file", name: "wrong.txt", path: "outside/wrong.txt" },
        ]),
      );
    await expect(readGitHubRepository(request, run)).rejects.toThrow(
      "Invalid directory response",
    );
    run.mockResolvedValue(
      JSON.stringify(
        Array.from({ length: 1000 }, (_, i) => ({
          type: "file",
          name: `${i}.txt`,
          path: `${i}.txt`,
          size: 1,
        })),
      ),
    );
    expect(await readGitHubRepository(request, run)).toMatchObject({
      ok: true,
      data: { content: { kind: "dir", truncated: true } },
    });
  });
});
