import type {
  GitHubAccount,
  GitHubErrorCode,
  GitHubRepository,
  GitHubRepositoryCommit,
  GitHubResult,
} from "@shared/github-contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

export type GitHubViewResult<T> =
  | GitHubResult<T>
  | { ok: false; code: "UNAVAILABLE"; message: string };

export const githubKeys = {
  account: ["github", "account"] as const,
  repositories: ["github", "repositories"] as const,
  repositoryCommits: (repository: string) =>
    ["github", "repository-commits", repository] as const,
};

const noBridge = <T>(): GitHubViewResult<T> => ({
  ok: false,
  code: "UNAVAILABLE",
  message: "仅桌面客户端支持 GitHub。",
});

async function invoke<T>(
  call: (api: NonNullable<Window["githubApi"]>) => Promise<GitHubResult<T>>,
): Promise<GitHubViewResult<T>> {
  const api = typeof window === "undefined" ? undefined : window.githubApi;
  if (!api) return noBridge();
  try {
    return await call(api);
  } catch {
    const code: GitHubErrorCode = "CLI_FAILED";
    return { ok: false, code, message: "GitHub 请求失败，请重试。" };
  }
}

export function getGitHubAccount(): Promise<GitHubViewResult<GitHubAccount>> {
  return invoke((api) => api.getAccount());
}

export function listGitHubRepositories(): Promise<
  GitHubViewResult<GitHubRepository[]>
> {
  return invoke((api) => api.listRepositories());
}

export async function listGitHubRepositoryCommits(
  repository: string,
  limit = 10,
): Promise<GitHubViewResult<GitHubRepositoryCommit[]>> {
  const api = typeof window === "undefined" ? undefined : window.githubApi;
  if (!api) return noBridge();
  if (!api.listRepositoryCommits) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "当前客户端不支持读取推送情况，请更新客户端。",
    };
  }
  try {
    return await api.listRepositoryCommits({ repository, limit });
  } catch {
    return {
      ok: false,
      code: "CLI_FAILED",
      message: "GitHub 请求失败，请重试。",
    };
  }
}

export function startGitHubSignIn(): Promise<
  GitHubViewResult<{ started: true }>
> {
  return invoke((api) => api.startSignIn());
}

export function signOutGitHub(): Promise<
  GitHubViewResult<{ signedOut: true }>
> {
  return invoke((api) => api.signOut());
}

export function configureGitHubGit(): Promise<
  GitHubViewResult<{ configured: true }>
> {
  return invoke((api) => api.configureGit());
}

export async function cancelGitHubSignIn(): Promise<void> {
  const api = typeof window === "undefined" ? undefined : window.githubApi;
  try {
    await api?.cancelSignIn();
  } catch {
    // The preference is already cleared locally; a late IPC failure must not trap the UI.
  }
}

export const GITHUB_SIGN_IN_TIMEOUT_MS = 180_000;
export const GITHUB_AUTO_REFRESH_MS = 60_000;

/**
 * GitHub 头像 URL 固定（`avatars.githubusercontent.com/u/<id>?v=4`），Chromium 会
 * 缓存旧图：用户换了头像后同一 src 不会重新请求。用查询数据刷新时刻做 cache-buster，
 * 每次重新读取账户（打开页面 / 点刷新 / 自动刷新）都会拿到新图。
 */
export function githubAvatarSrc(
  avatarUrl: string | null | undefined,
  updatedAt: number,
): string | null {
  if (!avatarUrl) return null;
  const sep = avatarUrl.includes("?") ? "&" : "?";
  return `${avatarUrl}${sep}cb=${updatedAt}`;
}

export function useGitHubAccount(poll = false, autoRefresh = false) {
  return useQuery({
    queryKey: githubKeys.account,
    queryFn: getGitHubAccount,
    retry: false,
    staleTime: 15_000,
    refetchInterval: poll
      ? 3_000
      : autoRefresh
        ? GITHUB_AUTO_REFRESH_MS
        : false,
  });
}

export function useGitHubRepositories(enabled = true, autoRefresh = false) {
  return useQuery({
    queryKey: githubKeys.repositories,
    queryFn: listGitHubRepositories,
    enabled,
    retry: false,
    staleTime: 15_000,
    refetchInterval: enabled && autoRefresh ? GITHUB_AUTO_REFRESH_MS : false,
  });
}

export function useGitHubRepositoryCommits(
  repository: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: githubKeys.repositoryCommits(repository ?? ""),
    queryFn: () => listGitHubRepositoryCommits(repository ?? ""),
    enabled: Boolean(repository) && enabled,
    retry: false,
    staleTime: 30_000,
  });
}

/** Shared sign-in handoff: the browser finishes gh's device flow while we poll. */
export function useGitHubSession(autoRefresh = false) {
  const [waiting, setWaiting] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const accountQuery = useGitHubAccount(waiting, autoRefresh);
  useEffect(() => {
    const result = accountQuery.data;
    if (result?.ok || (result && result.code !== "NOT_AUTHENTICATED")) {
      setWaiting(false);
    }
  }, [accountQuery.data]);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      setWaiting(false);
      setSignInError("GitHub 登录等待超时，请重试。");
      void cancelGitHubSignIn();
    }, GITHUB_SIGN_IN_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  const startSignIn = async () => {
    setSignInError(null);
    const result = await startGitHubSignIn();
    if (!result.ok) {
      setSignInError(result.message);
      setWaiting(false);
      return;
    }
    setWaiting(true);
  };
  const cancelSignIn = async () => {
    setWaiting(false);
    setSignInError(null);
    await cancelGitHubSignIn();
  };
  return { accountQuery, waiting, signInError, startSignIn, cancelSignIn };
}
