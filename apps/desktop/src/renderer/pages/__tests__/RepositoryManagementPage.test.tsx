// @vitest-environment jsdom

import { useUIStore } from "@/stores/ui";
import type { GitHubApi } from "@shared/github-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryManagementPage } from "../RepositoryManagementPage";

const api: GitHubApi = {
  getAccount: vi.fn(),
  listRepositories: vi.fn(),
  startSignIn: vi.fn(),
  cancelSignIn: vi.fn(),
  signOut: vi.fn(),
  configureGit: vi.fn(),
};
const account = {
  login: "octocat",
  name: null,
  avatarUrl: null,
  url: "https://github.com/octocat",
};
const repos = [
  {
    nameWithOwner: "octocat/private-lab",
    description: "Personal experiments",
    private: true,
    fork: false,
    language: "Python",
    pushedAt: "2026-12-18T07:26:47Z",
    url: "https://github.com/octocat/private-lab",
  },
  {
    nameWithOwner: "octocat/forked-project",
    description: null,
    private: false,
    fork: true,
    language: null,
    pushedAt: null,
    url: "https://github.com/octocat/forked-project",
  },
];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RepositoryManagementPage />
    </QueryClientProvider>,
  );
}

describe("RepositoryManagementPage · 仓库项目", () => {
  beforeEach(() => {
    vi.mocked(api.getAccount).mockReset();
    vi.mocked(api.listRepositories).mockReset();
    vi.mocked(api.startSignIn).mockReset();
    vi.mocked(api.cancelSignIn).mockReset();
    vi.mocked(api.signOut).mockReset();
    vi.mocked(api.configureGit).mockReset();
    window.githubApi = api;
    useUIStore.setState({ githubAutoRefresh: false });
  });
  afterEach(() => {
    cleanup();
    window.githubApi = undefined;
    useUIStore.setState({ githubAutoRefresh: false });
  });

  it("shows the account's repositories with visibility, language and last push", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({ ok: true, data: account });
    vi.mocked(api.listRepositories).mockResolvedValue({
      ok: true,
      data: repos,
    });
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "仓库项目管理" }),
    ).toBeTruthy();
    const row = (await screen.findByText("octocat/private-lab")).closest(
      "button",
    );
    expect(row).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "在 GitHub 打开 octocat/private-lab" })
        .getAttribute("href"),
    ).toBe(repos[0].url);
    expect(
      within(row as HTMLElement).getByText("Personal experiments"),
    ).toBeTruthy();
    expect(row?.textContent).toContain("Python · 私有 · 最近推送");
    const fork = screen.getByText("octocat/forked-project").closest("button");
    expect(fork?.textContent).toContain("公开 · Fork");
    expect(screen.getByText(/@octocat · 推送使用系统 Git 凭据/)).toBeTruthy();
  });

  it("refreshes the account and repository lists on demand", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({ ok: true, data: account });
    vi.mocked(api.listRepositories).mockResolvedValue({ ok: true, data: [] });
    renderPage();
    expect(await screen.findByText("还没有仓库")).toBeTruthy();
    const calls = vi.mocked(api.listRepositories).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(vi.mocked(api.listRepositories).mock.calls.length).toBeGreaterThan(
        calls,
      ),
    );
  });

  it("filters locally by ownership, visibility and language, then clears", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({ ok: true, data: account });
    vi.mocked(api.listRepositories).mockResolvedValue({
      ok: true,
      data: repos,
    });
    renderPage();
    expect(await screen.findByText("octocat/private-lab")).toBeTruthy();
    const origin = screen.getByRole("group", { name: "来源" });
    const visibility = screen.getByRole("group", { name: "可见性" });
    const language = screen.getByRole("group", { name: "语言" });
    const calls = vi.mocked(api.listRepositories).mock.calls.length;

    fireEvent.click(within(origin).getByRole("button", { name: "自建" }));
    expect(screen.getByText("octocat/private-lab")).toBeTruthy();
    expect(screen.queryByText("octocat/forked-project")).toBeNull();
    expect(screen.getByText("显示 1 / 2 个")).toBeTruthy();

    fireEvent.click(within(visibility).getByRole("button", { name: "公开" }));
    expect(screen.getByText("没有符合筛选条件的仓库")).toBeTruthy();
    fireEvent.click(within(origin).getByRole("button", { name: "全部" }));
    expect(screen.getByText("octocat/forked-project")).toBeTruthy();
    expect(screen.queryByText("octocat/private-lab")).toBeNull();

    fireEvent.click(within(visibility).getByRole("button", { name: "全部" }));
    fireEvent.click(within(language).getByRole("button", { name: "Python" }));
    expect(
      within(language)
        .getByRole("button", { name: "Python" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("octocat/private-lab")).toBeTruthy();
    expect(screen.queryByText("octocat/forked-project")).toBeNull();
    expect(api.listRepositories).toHaveBeenCalledTimes(calls);

    fireEvent.click(within(origin).getByRole("button", { name: "Fork" }));
    expect(screen.getByText("没有符合筛选条件的仓库")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("显示 2 / 2 个")).toBeTruthy();
    expect(screen.getByText("octocat/forked-project")).toBeTruthy();
  });

  it("offers GitHub sign-in when logged out and reads no repositories yet", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: false,
      code: "NOT_AUTHENTICATED",
      message: "尚未登录 GitHub。",
    });
    vi.mocked(api.startSignIn).mockResolvedValue({
      ok: true,
      data: { started: true },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "使用 GitHub 登录" }),
    );
    await waitFor(() => expect(api.startSignIn).toHaveBeenCalledTimes(1));
    expect(api.listRepositories).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "取消登录" })).toBeTruthy();
    expect(screen.queryByText("消息")).toBeNull();
  });

  it("surfaces CLI failures instead of fabricating an empty repository list", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: false,
      code: "GH_MISSING",
      message: "未找到 GitHub CLI，请先安装 gh。",
    });
    renderPage();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "未找到 GitHub CLI",
    );
    expect(screen.queryByText("还没有仓库")).toBeNull();
    expect(api.listRepositories).not.toHaveBeenCalled();
  });
});
