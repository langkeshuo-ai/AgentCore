/**
 * [INPUT]: Existing gh runner and validated repository/path/commit request.
 * [OUTPUT]: Commit-pinned, bounded, read-only directory/text/binary and recent-commit results.
 * [POS]: GitHub content boundary; no shell, credentials, clone or writes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  GitHubRepositoryCommit,
  GitHubRepositoryCommitsRequest,
  GitHubRepositoryContent,
  GitHubRepositoryRead,
  GitHubRepositoryRequest,
  GitHubResult,
} from "@shared/github-contract";
import { TextDecoder } from "node:util";
const MAX_BYTES = 1024 * 1024;
const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const error = (message: string): GitHubResult<never> => ({
  ok: false,
  code: "INVALID_REQUEST",
  message,
});
const segment = (value: string) =>
  value !== "." && value !== ".." && /^[A-Za-z0-9_.-]+$/.test(value);
function validPath(path: string) {
  return (
    path.length <= 2048 &&
    !Array.from(path).some(
      (c) =>
        c === String.fromCharCode(92) ||
        c.charCodeAt(0) < 32 ||
        c.charCodeAt(0) === 127,
    ) &&
    (path === "" ||
      path
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."))
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function mapContent(data: unknown, path: string): GitHubRepositoryContent {
  if (Array.isArray(data)) {
    const entries = data.map((row: unknown) => {
      if (
        !record(row) ||
        typeof row.path !== "string" ||
        typeof row.name !== "string" ||
        !validPath(row.path) ||
        row.path !== (path ? `${path}/${row.name}` : row.name) ||
        row.name.includes("/") ||
        typeof row.type !== "string"
      )
        throw new Error("Invalid directory response");
      return {
        path: row.path,
        name: row.name,
        isDir: row.type === "dir",
        sizeBytes: typeof row.size === "number" ? row.size : undefined,
      };
    });
    return { kind: "dir", entries, truncated: data.length >= 1000 };
  }
  if (
    !record(data) ||
    typeof data.size !== "number" ||
    data.size < 0 ||
    data.path !== path
  )
    throw new Error("Invalid file response");
  if (data.size > MAX_BYTES) return { kind: "too-large" };
  if (data.type !== "file" || data.submodule_git_url)
    return {
      kind: "binary",
      size: data.size,
      reason: "链接或子模块不在此预览",
    };
  if (data.encoding !== "base64" || typeof data.content !== "string")
    throw new Error("Missing file content");
  const encoded = data.content.replace(/\s/g, "");
  if (
    encoded.length > Math.ceil(MAX_BYTES / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      encoded,
    )
  )
    throw new Error("Invalid base64 content");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== data.size) throw new Error("Incomplete file content");
  if (bytes.includes(0)) return { kind: "binary", size: bytes.length };
  try {
    return {
      kind: "text",
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      truncated: false,
    };
  } catch {
    return { kind: "binary", size: bytes.length, reason: "非 UTF-8 文件" };
  }
}
export async function readGitHubRepository(
  request: GitHubRepositoryRequest,
  run: (args: readonly string[]) => Promise<string>,
): Promise<GitHubResult<GitHubRepositoryRead>> {
  if (
    !record(request) ||
    typeof request.repository !== "string" ||
    typeof request.path !== "string" ||
    request.repository.length > 201 ||
    request.repository.split("/").length !== 2 ||
    !request.repository.split("/").every(segment) ||
    !validPath(request.path) ||
    (request.ref !== undefined &&
      (typeof request.ref !== "string" || !SHA.test(request.ref)))
  )
    return error("仓库、路径或提交无效，请重新打开仓库。");
  const repo = request.repository.split("/").map(encodeURIComponent).join("/");
  let ref = request.ref;
  if (!ref) {
    try {
      ref = (
        await run([
          "api",
          "--method",
          "GET",
          `repos/${repo}/commits/HEAD`,
          "--jq",
          ".sha",
        ])
      ).trim();
    } catch (err) {
      if (request.path === "" && record(err) && err.code === "EMPTY_REPOSITORY")
        return {
          ok: true,
          data: {
            ref: null,
            content: { kind: "dir", entries: [], truncated: false },
          },
        };
      throw err;
    }
    if (!SHA.test(ref)) throw new Error("Invalid commit response");
  }
  const path = request.path.split("/").map(encodeURIComponent).join("/");
  const data: unknown = JSON.parse(
    await run([
      "api",
      "--method",
      "GET",
      `repos/${repo}/contents/${path}?ref=${ref}`,
    ]),
  );
  return { ok: true, data: { ref, content: mapContent(data, request.path) } };
}

function mapCommit(row: unknown): GitHubRepositoryCommit {
  if (!record(row) || typeof row.sha !== "string" || !SHA.test(row.sha))
    throw new Error("Invalid commit response");
  const commit: Record<string, unknown> = record(row.commit)
    ? row.commit
    : {};
  const author: Record<string, unknown> = record(commit.author)
    ? commit.author
    : {};
  return {
    sha: row.sha,
    message: typeof commit.message === "string" ? commit.message : "",
    authorName: typeof author.name === "string" ? author.name : null,
    authoredAt: typeof author.date === "string" ? author.date : null,
    url: typeof row.html_url === "string" ? row.html_url : null,
  };
}

export async function readGitHubRepositoryCommits(
  request: GitHubRepositoryCommitsRequest,
  run: (args: readonly string[]) => Promise<string>,
): Promise<GitHubResult<GitHubRepositoryCommit[]>> {
  if (
    !record(request) ||
    typeof request.repository !== "string" ||
    request.repository.length > 201 ||
    request.repository.split("/").length !== 2 ||
    !request.repository.split("/").every(segment) ||
    (request.limit !== undefined &&
      (!Number.isInteger(request.limit) ||
        request.limit < 1 ||
        request.limit > 20))
  )
    return error("仓库或提交数量无效，请重新打开仓库。");
  const limit = request.limit ?? 10;
  const repo = request.repository.split("/").map(encodeURIComponent).join("/");
  let data: unknown;
  try {
    data = JSON.parse(
      await run([
        "api",
        "--method",
        "GET",
        `repos/${repo}/commits?per_page=${limit}`,
      ]),
    );
  } catch (err) {
    if (record(err) && err.code === "EMPTY_REPOSITORY") {
      return { ok: true, data: [] };
    }
    throw err;
  }
  if (!Array.isArray(data)) throw new Error("Invalid commits response");
  return { ok: true, data: data.map(mapCommit) };
}
