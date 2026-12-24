// @vitest-environment jsdom
import type { GitHubApi } from "@shared/github-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GITHUB_AUTO_REFRESH_MS,
  GITHUB_SIGN_IN_TIMEOUT_MS,
  useGitHubSession,
} from "../useGitHub";

const api: GitHubApi = {
  getAccount: vi.fn(),
  listRepositories: vi.fn(),
  startSignIn: vi.fn(),
  cancelSignIn: vi.fn(),
  signOut: vi.fn(),
  configureGit: vi.fn(),
};

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useGitHubSession · 登录等待边界", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(api.getAccount).mockReset();
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: false,
      code: "NOT_AUTHENTICATED",
      message: "尚未登录 GitHub。",
    });
    vi.mocked(api.startSignIn).mockReset();
    vi.mocked(api.startSignIn).mockResolvedValue({
      ok: true,
      data: { started: true },
    });
    vi.mocked(api.cancelSignIn).mockReset();
    vi.mocked(api.cancelSignIn).mockResolvedValue(undefined);
    window.githubApi = api;
  });
  afterEach(() => {
    vi.useRealTimers();
    window.githubApi = undefined;
  });

  it("stops polling, re-enables login and cancels the helper after the timeout", async () => {
    const { result, unmount } = renderHook(() => useGitHubSession(), {
      wrapper,
    });
    await act(async () => {
      await result.current.startSignIn();
    });
    expect(result.current.waiting).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GITHUB_SIGN_IN_TIMEOUT_MS);
    });
    expect(result.current.waiting).toBe(false);
    expect(result.current.signInError).toBe("GitHub 登录等待超时，请重试。");
    expect(api.cancelSignIn).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("refreshes on the opted-in interval", async () => {
    const { unmount } = renderHook(() => useGitHubSession(true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getAccount).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GITHUB_AUTO_REFRESH_MS);
    });
    expect(api.getAccount).toHaveBeenCalledTimes(2);
    unmount();
  });
});
