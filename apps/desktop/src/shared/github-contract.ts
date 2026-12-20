/**
 * [INPUT]: 桌面 GitHub 账户、仓库与提交固定的内容数据形状。
 * [OUTPUT]: GitHub IPC 通道、请求、结果与 GitHubApi 类型。
 * [POS]: 主进程、preload 与 renderer 共享的 GitHub 契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
export const GITHUB_CHANNELS = {
  account: "github:account",
  repositories: "github:repositories",
  readRepository: "github:repository-read",
  listRepositoryCommits: "github:repository-commits",
  signIn: "github:sign-in",
  cancelSignIn: "github:sign-in-cancel",
  signOut: "github:sign-out",
  configureGit: "github:configure-git",
} as const;

export type GitHubErrorCode =
  | "GH_MISSING"
  | "NOT_AUTHENTICATED"
  | "SIGN_IN_FAILED"
  | "TIMEOUT"
  | "CLI_FAILED"
  | "INVALID_REQUEST"
  | "EMPTY_REPOSITORY";

export type GitHubResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: GitHubErrorCode; message: string };

export interface GitHubAccount {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  url: string;
}

export interface GitHubRepository {
  nameWithOwner: string;
  description: string | null;
  private: boolean;
  fork: boolean;
  language: string | null;
  pushedAt: string | null;
  url: string;
}

/** Read-only content pinned to a commit, never a renderer-supplied URL. */
export interface GitHubRepositoryRequest {
  repository: string;
  path: string;
  ref?: string;
}
export interface GitHubRepositoryEntry {
  path: string;
  name: string;
  isDir: boolean;
  sizeBytes?: number;
}
export type GitHubRepositoryContent =
  | { kind: "dir"; entries: GitHubRepositoryEntry[]; truncated: boolean }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "binary"; size?: number; reason?: string }
  | { kind: "too-large" };
export interface GitHubRepositoryRead {
  ref: string | null;
  content: GitHubRepositoryContent;
}

export interface GitHubRepositoryCommit {
  sha: string;
  message: string;
  authorName: string | null;
  authoredAt: string | null;
  url: string | null;
}

export interface GitHubRepositoryCommitsRequest {
  repository: string;
  limit?: number;
}

export interface GitHubApi {
  /** Optional for older installed bridge interoperability. */
  readRepository?(
    request: GitHubRepositoryRequest,
  ): Promise<GitHubResult<GitHubRepositoryRead>>;
  /** Optional for older installed bridge interoperability. */
  listRepositoryCommits?(
    request: GitHubRepositoryCommitsRequest,
  ): Promise<GitHubResult<GitHubRepositoryCommit[]>>;
  getAccount(): Promise<GitHubResult<GitHubAccount>>;
  listRepositories(): Promise<GitHubResult<GitHubRepository[]>>;
  startSignIn(): Promise<GitHubResult<{ started: true }>>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<GitHubResult<{ signedOut: true }>>;
  configureGit(): Promise<GitHubResult<{ configured: true }>>;
}
