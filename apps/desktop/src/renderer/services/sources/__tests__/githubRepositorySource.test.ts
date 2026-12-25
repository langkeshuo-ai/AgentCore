import type { GitHubApi } from "@shared/github-contract";
// @vitest-environment jsdom
/**
 * [INPUT]: Synthetic existing GitHub bridge results.
 * [OUTPUT]: Adapter pinning, retry, empty and read-only capability tests.
 * [POS]: Repository-only source unit tests; no IO or credentials.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitHubRepositorySource } from "../githubRepositorySource";
const previous = window.githubApi;
afterEach(() => {
  window.githubApi = previous;
});
function bridge() {
  const readRepository = vi.fn<NonNullable<GitHubApi["readRepository"]>>();
  window.githubApi = { ...previous, readRepository } as GitHubApi;
  return readRepository;
}
const ref = "a".repeat(40);
const root = {
  ok: true as const,
  data: {
    ref,
    content: { kind: "dir" as const, entries: [], truncated: false },
  },
};
describe("GitHub FileSource", () => {
  it("shares one HEAD snapshot across concurrent calls, pins child reads and remains read-only", async () => {
    const read = bridge()
      .mockResolvedValueOnce(root)
      .mockResolvedValue({
        ok: true,
        data: {
          ref,
          content: { kind: "text", text: "pinned", truncated: false },
        },
      });
    const source = createGitHubRepositorySource("owner/repo");
    if (!source.listDirBounded) throw new Error("listDirBounded missing");
    await Promise.all([source.listDir(""), source.listDirBounded("")]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await source.read("readme.md")).toMatchObject({
      kind: "text",
      text: "pinned",
    });
    expect(read).toHaveBeenLastCalledWith({
      repository: "owner/repo",
      path: "readme.md",
      ref,
    });
    expect(source.caps).toEqual({
      watch: false,
      transfer: false,
      edit: false,
      snapshots: false,
    });
    await expect(source.delete("readme.md")).rejects.toThrow("仅供浏览");
  });
  it("allows explicit retry after failed root reads", async () => {
    const read = bridge()
      .mockResolvedValueOnce({ ok: false, code: "TIMEOUT", message: "timeout" })
      .mockResolvedValueOnce(root);
    const source = createGitHubRepositorySource("owner/repo");
    await expect(source.listDir("")).rejects.toThrow("timeout");
    expect(await source.listDir("")).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("rejects a response for another commit", async () => {
    bridge()
      .mockResolvedValueOnce(root)
      .mockResolvedValue({
        ok: true,
        data: {
          ref: "b".repeat(40),
          content: { kind: "text", text: "wrong", truncated: false },
        },
      });
    await expect(
      createGitHubRepositorySource("owner/repo").read("readme.md"),
    ).rejects.toThrow("提交不一致");
  });
  it("empty repositories do not issue child reads and old bridges fail visibly", async () => {
    const read = bridge().mockResolvedValue({
      ...root,
      data: { ...root.data, ref: null },
    });
    const source = createGitHubRepositorySource("owner/repo");
    expect(await source.listDir("")).toEqual([]);
    await expect(source.read("missing.md")).rejects.toThrow("没有提交");
    expect(read).toHaveBeenCalledTimes(1);
    window.githubApi = undefined;
    await expect(
      createGitHubRepositorySource("owner/other").listDir(""),
    ).rejects.toThrow("更新桌面客户端");
  });
});
