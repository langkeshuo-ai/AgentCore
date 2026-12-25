// @vitest-environment jsdom
import { SidePanel } from "@/components/layout/SidePanel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryClient } from "@/lib/queryClient";
import { workspaceKeys } from "@/lib/queryKeys";
import { useConversationStore } from "@/stores/conversation";
import { WORKSPACE_TAB_ID, useSidePanelStore } from "@/stores/sidePanel";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom 无 ResizeObserver；HorizontalTabStrip 会挂观察器。
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const layoutState = vi.hoisted(() => ({ isNarrow: false }));

vi.mock("@/lib/narrowLayout", () => ({
  useNarrowLayoutState: () => ({
    isNarrow: layoutState.isNarrow,
    hideChrome: false,
    conversationDrawerOpen: false,
    setConversationDrawerOpen: () => undefined,
  }),
}));

vi.mock("@/components/workspace/WorkspacePanel", () => ({
  WorkspaceMode: () => null,
}));
vi.mock("@/components/workspace/ConversationChangesPanel", () => ({
  ConversationChangesPanel: () => <div data-testid="changes-body" />,
}));
vi.mock("@/components/workspace/BrowserPanel", () => ({
  BrowserPanel: () => null,
}));
vi.mock("@/components/workspace/BrowserLivePanel", () => ({
  useBrowserRegion: () => ({ show: false, conversationId: null }),
}));
vi.mock("@/components/terminal/TerminalPanel", () => ({
  TerminalPanelBody: () => null,
  useTerminalRegion: () => ({ show: false }),
}));
vi.mock("@/components/layout/FileTabSurface", () => ({
  FileTabSurface: () => null,
}));
vi.mock("@/components/chat/detail/RunDetailScroll", () => ({
  RunDetailScroll: () => null,
}));
vi.mock("@/components/chat/Markdown", () => ({
  Markdown: () => null,
}));
vi.mock("@/components/layout/DesktopFloatWindowBridge", () => ({
  closeOsFloatWindowsForTabs: () => undefined,
}));
vi.mock("@/lib/toast", () => ({
  notifyError: () => undefined,
}));

function renderPanel(): void {
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SidePanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(workspaceKeys.list, []);
  layoutState.isNarrow = false;
  window.__NATIVE__ = undefined;
  useConversationStore.setState({ currentConversationId: "c1" });
  useSidePanelStore.setState({
    open: true,
    width: 400,
    tabs: [],
    activeTabId: WORKSPACE_TAB_ID,
    floats: [],
    focusSurface: { type: "dock" },
    changesOpen: false,
    changesFocusMessageId: null,
    dismissedContexts: new Set(),
    pendingBadge: 0,
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  window.__NATIVE__ = undefined;
  layoutState.isNarrow = false;
});

describe("SidePanel pop-out chrome", () => {
  it("shows pop-out on a wide desktop viewport", () => {
    renderPanel();
    expect(screen.getByRole("button", { name: "弹出 工作区" })).toBeTruthy();
  });

  it("hides pop-out on a narrow viewport", () => {
    layoutState.isNarrow = true;
    renderPanel();
    expect(screen.queryByRole("button", { name: "弹出 工作区" })).toBeNull();
  });

  it("hides pop-out when window.__NATIVE__ is set", () => {
    window.__NATIVE__ = true;
    renderPanel();
    expect(screen.queryByRole("button", { name: "弹出 工作区" })).toBeNull();
  });
});

describe("SidePanel workspace navigation scope", () => {
  it.each([
    {
      kind: "terminal" as const,
      id: "terminal:hub",
      title: "终端",
      sessionId: null,
    },
    {
      kind: "browser" as const,
      id: "browser:team",
      title: "浏览器",
    },
  ])("hides workspace navigation while $kind is active", (tab) => {
    useSidePanelStore.setState({ tabs: [tab], activeTabId: tab.id });
    renderPanel();

    expect(
      screen.queryByRole("navigation", { name: "活动面板导航" }),
    ).toBeNull();
    expect(screen.queryByTestId("activity-environment")).toBeNull();
  });
});

describe("SidePanel 改动 tab（按需 / 可关）", () => {
  it("removes 改动 from workspace navigation until opened through the original entry", () => {
    renderPanel();
    expect(
      within(screen.getByLabelText("侧面板标签")).queryByRole("button", {
        name: "改动",
      }),
    ).toBeNull();
    expect(screen.queryByTestId("changes-body")).toBeNull();
    expect(
      within(
        screen.getByRole("navigation", { name: "活动面板导航" }),
      ).queryByRole("button", { name: "改动" }),
    ).toBeNull();
  });

  it("still opens the 改动 body through showChanges used by the original composer chip", async () => {
    renderPanel();
    act(() => useSidePanelStore.getState().showChanges());
    expect(useSidePanelStore.getState().changesOpen).toBe(true);
    expect(await screen.findByTestId("changes-body")).toBeTruthy();
  });

  it("keeps 改动 out of both workspace navigation and the + menu", async () => {
    renderPanel();
    expect(
      within(
        screen.getByRole("navigation", { name: "活动面板导航" }),
      ).queryByRole("button", {
        name: "改动",
      }),
    ).toBeNull();
    expect(
      within(screen.getByLabelText("侧面板标签")).queryByRole("button", {
        name: "改动",
      }),
    ).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "新建标签" }), {
      key: "ArrowDown",
    });
    expect(
      within(screen.getByRole("menu")).queryByRole("menuitem", {
        name: "改动",
      }),
    ).toBeNull();
    act(() => useSidePanelStore.getState().showChanges());
    expect(await screen.findByTestId("changes-body")).toBeTruthy();
  });

  it("keeps 改动 open across remount of the same conversation", async () => {
    useSidePanelStore.getState().showChanges();
    renderPanel();
    cleanup();
    renderPanel();
    expect(useSidePanelStore.getState().changesOpen).toBe(true);
    expect(await screen.findByTestId("changes-body")).toBeTruthy();
  });

  it("unloads 改动 when the conversation changes", async () => {
    useSidePanelStore.getState().showChanges();
    renderPanel();
    await act(async () => {
      useConversationStore.setState({ currentConversationId: "c2" });
    });
    await waitFor(() => {
      expect(useSidePanelStore.getState().changesOpen).toBe(false);
    });
  });
});
