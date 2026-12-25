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
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubAccountSettings } from "../GitHubAccountSettings";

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
  name: "Mona",
  avatarUrl: "https://avatars.example/octocat",
  url: "https://github.com/octocat",
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GitHubAccountSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("GitHubAccountSettings · 私有构建账户页", () => {
  beforeEach(() => {
    vi.mocked(api.getAccount).mockReset();
    vi.mocked(api.listRepositories).mockReset();
    vi.mocked(api.startSignIn).mockReset();
    vi.mocked(api.cancelSignIn).mockReset();
    vi.mocked(api.signOut).mockReset();
    vi.mocked(api.configureGit).mockReset();
    useUIStore.setState({ githubAutoRefresh: false });
    window.githubApi = api;
  });
  afterEach(() => {
    cleanup();
    useUIStore.setState({ githubAutoRefresh: false });
    window.githubApi = undefined;
  });

  it("replaces the upstream account forms with the signed-in GitHub identity", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: true,
      data: account,
    });
    vi.mocked(api.listRepositories).mockResolvedValue({
      ok: true,
      data: [
        {
          nameWithOwner: "octocat/demo",
          description: null,
          private: true,
          fork: false,
          language: "TypeScript",
          pushedAt: null,
          url: "https://github.com/octocat/demo",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("Mona")).toBeTruthy();
    expect(screen.getByText("@octocat · 1 个仓库")).toBeTruthy();
    expect(
      screen.getByText(
        /账户页查询走 GitHub CLI；本地提交、推送仍由系统 Git 凭据决定，可在下方为 github\.com 的 HTTPS Git 操作配置 gh 凭据助手。/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /GitHub 主页/ }).getAttribute("href"),
    ).toBe(account.url);
    expect(
      screen.getByRole("link", { name: "查看仓库" }).getAttribute("href"),
    ).toBe("/repos");
    expect(screen.queryByText("修改密码")).toBeNull();
    expect(screen.queryByText("登录设备")).toBeNull();
    expect(screen.queryByRole("button", { name: /注销/ })).toBeNull();
  });

  it("explains the gh credential-helper scope and limits before configuring GitHub HTTPS credentials", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({ ok: true, data: account });
    vi.mocked(api.listRepositories).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(api.configureGit).mockResolvedValue({
      ok: true,
      data: { configured: true },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "配置 GitHub HTTPS 凭据" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "配置 GitHub HTTPS 凭据？" }),
    ).toBeTruthy();
    const description = within(dialog).getByText(
      /gh auth setup-git --hostname github\.com/,
    ).textContent;
    expect(description).toContain(
      "只影响使用系统或全局 GitHub HTTPS 凭据助手的 github.com 操作",
    );
    expect(description).toContain("不配置 SSH");
    expect(description).toContain("不会覆盖仓库自己的凭据设置");
    expect(description).toContain(
      "git config --global --unset-all credential.https://github.com.helper",
    );
    expect(description).toContain("只移除 gh 的 credential.helper 配置条目");
    expect(description).toContain("不会自动恢复之前使用的 GCM 等凭据助手");
    expect(description).not.toContain("撤销");
    expect(api.configureGit).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "配置凭据助手" }),
    );
    await waitFor(() => expect(api.configureGit).toHaveBeenCalledTimes(1));
    expect(api.configureGit).toHaveBeenCalledWith();
    expect((await screen.findByRole("status")).textContent).toBe(
      "已为 github.com 的 HTTPS Git 操作配置 gh 凭据助手。",
    );
    expect(api.configureGit).toHaveBeenCalledTimes(1);
  });

  it("signs out after confirmation and returns to the login state", async () => {
    let signedIn = true;
    vi.mocked(api.getAccount).mockImplementation(async () =>
      signedIn
        ? { ok: true, data: account }
        : {
            ok: false,
            code: "NOT_AUTHENTICATED",
            message: "尚未登录 GitHub。",
          },
    );
    vi.mocked(api.listRepositories).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(api.signOut).mockImplementation(async () => {
      signedIn = false;
      return { ok: true, data: { signedOut: true } };
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "退出 GitHub" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/不会删除本地项目、对话或仓库/),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "退出 GitHub" }),
    );
    await waitFor(() => expect(api.signOut).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("button", { name: "使用 GitHub 登录" }),
    ).toBeTruthy();
    expect((await screen.findByRole("status")).textContent).toBe(
      "已退出 GitHub；本地项目和对话未受影响。",
    );
  });

  it("switches accounts by signing out before opening the browser login", async () => {
    let signedIn = true;
    vi.mocked(api.getAccount).mockImplementation(async () =>
      signedIn
        ? { ok: true, data: account }
        : {
            ok: false,
            code: "NOT_AUTHENTICATED",
            message: "尚未登录 GitHub。",
          },
    );
    vi.mocked(api.listRepositories).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(api.signOut).mockImplementation(async () => {
      signedIn = false;
      return { ok: true, data: { signedOut: true } };
    });
    vi.mocked(api.startSignIn).mockResolvedValue({
      ok: true,
      data: { started: true },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "切换 GitHub 账号" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "退出并切换" }));
    await waitFor(() => expect(api.signOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.startSignIn).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("button", { name: "等待 GitHub 登录…" }),
    ).toBeTruthy();
  });

  it("toggles and persists automatic refresh from the settings page", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({ ok: true, data: account });
    vi.mocked(api.listRepositories).mockResolvedValue({ ok: true, data: [] });
    renderPage();
    const toggle = await screen.findByRole("switch", { name: "自动刷新" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(useUIStore.getState().githubAutoRefresh).toBe(true);
  });

  it("hands an unauthenticated user to the browser flow and polls for completion", async () => {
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
    const login = await screen.findByRole("button", {
      name: "使用 GitHub 登录",
    });
    expect(api.listRepositories).not.toHaveBeenCalled();
    fireEvent.click(login);
    await waitFor(() => expect(api.startSignIn).toHaveBeenCalledTimes(1));
    expect(
      (
        await screen.findByRole("button", { name: "等待 GitHub 登录…" })
      ).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消登录" }));
    await waitFor(() => expect(api.cancelSignIn).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("button", { name: "使用 GitHub 登录" }),
    ).toBeTruthy();
  });

  it("shows an honest unavailable state outside Electron", async () => {
    window.githubApi = undefined;
    renderPage();
    expect(await screen.findByText("仅桌面客户端支持 GitHub。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /GitHub 登录/ })).toBeNull();
  });
});
