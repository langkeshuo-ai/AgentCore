// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSidebarStore } from "@/stores/sidebar";
import type { GitHubApi } from "@shared/github-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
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

function renderMenu() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <UserMenu />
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

  it("展开态显示 GitHub 身份，只保留设置入口", async () => {
    useSidebarStore.setState({ collapsed: false });
    renderMenu();
    expect(await screen.findByText("Mona")).toBeTruthy();
    expect(screen.queryByText("octocat")).toBeNull();
    expect(screen.queryByRole("button", { name: "登出" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
  });
});
