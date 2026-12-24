// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSidebarStore } from "@/stores/sidebar";
import type { GitHubApi } from "@shared/github-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserMenu } from "../UserMenu";

const api: GitHubApi = {
  getAccount: vi.fn(),
  listRepositories: vi.fn(),
  startSignIn: vi.fn(),
  cancelSignIn: vi.fn(),
  signOut: vi.fn(),
  configureGit: vi.fn(),
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderMenu(overlay = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <UserMenu overlay={overlay} />
          <LocationProbe />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSidebarStore.setState({ collapsed: false });
  vi.mocked(api.getAccount).mockReset();
  vi.mocked(api.getAccount).mockResolvedValue({
    ok: true,
    data: {
      login: "octocat",
      name: "Mona",
      avatarUrl: null,
      url: "https://github.com/octocat",
    },
  });
  window.githubApi = api;
});

afterEach(() => {
  cleanup();
  window.githubApi = undefined;
});

describe("UserMenu · 折叠可达性", () => {
  it("折叠态头像打开设置菜单，不再提供内部账户登出", async () => {
    useSidebarStore.setState({ collapsed: true });
    renderMenu();

    const trigger = screen.getByRole("button", { name: "账户菜单" });
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);

    expect(await screen.findByText("设置")).toBeTruthy();
    expect(screen.queryByText("登出")).toBeNull();
  });

  it("GitHub 头像加载失败后显示首字母回退并保留缓存破新参数", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: true,
      data: {
        login: "octocat",
        name: "Mona",
        avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
        url: "https://github.com/octocat",
      },
    });

    renderMenu();
    const avatar = await screen.findByRole("img", { name: "Mona" });
    expect(avatar.getAttribute("src")).toContain("cb=");

    fireEvent.error(avatar);

    expect(await screen.findByText("M")).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Mona" })).toBeNull();
  });

  it("GitHub 头像加载失败后显示首字母回退并保留缓存破新参数", async () => {
    vi.mocked(api.getAccount).mockResolvedValue({
      ok: true,
      data: {
        login: "octocat",
        name: "Mona",
        avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
        url: "https://github.com/octocat",
      },
    });
    renderMenu();
    const avatar = await screen.findByRole("img", { name: "Mona" });
    expect(avatar.getAttribute("src")).toContain("cb=");
    fireEvent.error(avatar);
    expect(await screen.findByText("M")).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Mona" })).toBeNull();
  });

  it("展开态显示 GitHub 身份，只保留设置入口", async () => {
    useSidebarStore.setState({ collapsed: false });
    renderMenu();
    expect(await screen.findByText("Mona")).toBeTruthy();
    expect(screen.queryByText("octocat")).toBeNull();
    expect(screen.queryByRole("button", { name: "登出" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
  });

  it("文件菜单里分本机文件与仓库项目，工具箱在头像旁", async () => {
    useSidebarStore.setState({ collapsed: false });
    renderMenu();
    const files = screen.getByRole("button", { name: "文件" });
    fireEvent.pointerDown(files);
    fireEvent.click(files);
    expect(await screen.findByText("本机文件")).toBeTruthy();
    expect(screen.getByText("仓库项目")).toBeTruthy();
    fireEvent.click(screen.getByText("本机文件"));
    expect(screen.getByTestId("location").textContent).toBe("/files");

    fireEvent.pointerDown(files);
    fireEvent.click(files);
    fireEvent.click(await screen.findByText("仓库项目"));
    expect(screen.getByTestId("location").textContent).toBe("/repos");

    fireEvent.click(screen.getByRole("button", { name: "工具箱" }));
    expect(screen.getByTestId("location").textContent).toBe("/toolbox");
  });

  it("折叠态文件与工具箱仍在头像旁", async () => {
    useSidebarStore.setState({ collapsed: true });
    renderMenu();
    expect(screen.getByRole("button", { name: "文件" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "工具箱" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "账户菜单" })).toBeTruthy();
  });

  it("overlay 不显示工具箱", () => {
    useSidebarStore.setState({ collapsed: false });
    renderMenu(true);
    expect(screen.getByRole("button", { name: "文件" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "工具箱" })).toBeNull();
  });
});
