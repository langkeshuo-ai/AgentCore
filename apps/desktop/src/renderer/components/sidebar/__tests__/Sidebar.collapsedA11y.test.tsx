// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSidebarStore } from "@/stores/sidebar";
import { useUIStore } from "@/stores/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../Sidebar";

vi.mock("@/lib/newConversation", () => ({
  startNewConversation: vi.fn(),
}));

vi.mock("@/stores/messaging", () => ({
  useUnreadTotal: () => 0,
}));

vi.mock("../RecentConversations", () => ({
  RecentConversations: () => null,
  ViewAllConversations: () => null,
}));

vi.mock("../PinnedConversations", () => ({
  PinnedConversations: () => null,
}));

vi.mock("../WorkspaceGroups", () => ({
  WorkspaceGroups: () => null,
}));

vi.mock("../UserMenu", () => ({
  UserMenu: () => <div data-testid="user-menu" />,
}));

let webClient = false;

vi.mock("@/lib/capabilities", () => ({
  isWebClient: () => webClient,
  hasLocalCliSessions: () => true,
}));

vi.mock("@/lib/railHotkeys", () => ({
  RailHotkeySlotsProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => children,
}));

function renderSidebar() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <Sidebar />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  webClient = false;
  useSidebarStore.setState({ collapsed: false });
  useUIStore.setState({ searchOpen: false, searchInitialQuery: "" });
});

afterEach(() => {
  cleanup();
});

describe("Sidebar · 折叠导航可达性", () => {
  it("折叠态主导航按钮带 aria-label", () => {
    useSidebarStore.setState({ collapsed: true });
    renderSidebar();

    expect(screen.getByRole("button", { name: "新对话" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "文件" })).toBeNull();
    expect(screen.queryByRole("button", { name: "仓库项目" })).toBeNull();
    expect(screen.queryByRole("button", { name: "本机文件" })).toBeNull();
    expect(screen.queryByRole("button", { name: "消息" })).toBeNull();
    expect(screen.queryByRole("button", { name: "工具箱" })).toBeNull();
  });

  it("web 端折叠态搜索假入口带 aria-label", () => {
    webClient = true;
    useSidebarStore.setState({ collapsed: true });
    renderSidebar();

    expect(screen.getByRole("button", { name: "搜索或运行命令" })).toBeTruthy();
  });
});

describe("Sidebar · 搜索假入口（web / 窄屏）", () => {
  it("桌面端搜索在顶栏，侧栏不重复渲染搜索假入口", () => {
    renderSidebar();

    expect(screen.queryByRole("button", { name: /搜索或运行命令/ })).toBeNull();
  });

  it("web 端展开态渲染搜索假入口并打开命令面板", () => {
    webClient = true;
    renderSidebar();

    const trigger = screen.getByRole("button", { name: /搜索或运行命令/ });
    fireEvent.click(trigger);
    expect(useUIStore.getState().searchOpen).toBe(true);
  });

  it("web 端搜索假入口和主导航同在一个 nav 栈", () => {
    webClient = true;
    renderSidebar();

    const nav = screen.getByRole("navigation");
    expect(
      within(nav).getByRole("button", { name: /搜索或运行命令/ }),
    ).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "新对话" })).toBeTruthy();
  });

  it("展开态主导航只留新对话，文件与工具箱收进用户区", () => {
    renderSidebar();
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("button", { name: "新对话" })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: "文件" })).toBeNull();
    expect(within(nav).queryByRole("button", { name: "仓库项目" })).toBeNull();
    expect(within(nav).queryByRole("button", { name: "工具箱" })).toBeNull();
  });
});
