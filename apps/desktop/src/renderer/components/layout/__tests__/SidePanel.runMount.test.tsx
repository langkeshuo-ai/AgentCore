// @vitest-environment jsdom
import { SidePanel } from "@/components/layout/SidePanel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatPaneId } from "@/lib/chatPane";
import { queryClient } from "@/lib/queryClient";
import { workspaceKeys } from "@/lib/queryKeys";
import { MID, plan, started } from "@/stores/__tests__/execution/fixtures";
import { useConversationStore } from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import { WORKSPACE_TAB_ID, useSidePanelStore } from "@/stores/sidePanel";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock("@/lib/narrowLayout", () => ({
  useNarrowLayoutState: () => ({
    isNarrow: false,
    hideChrome: false,
    conversationDrawerOpen: false,
    setConversationDrawerOpen: () => undefined,
  }),
}));

vi.mock("@/components/workspace/WorkspacePanel", () => ({
  WorkspaceMode: () => (
    <div data-testid="workspace-owner">{useChatPaneId() ?? "empty"}</div>
  ),
}));
vi.mock("@/components/workspace/ConversationChangesPanel", () => ({
  ConversationChangesPanel: () => (
    <div data-testid="changes-owner">{useChatPaneId() ?? "empty"}</div>
  ),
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
  RunDetailScroll: ({ runId }: { runId: string }) => (
    <div
      data-testid={`run-body-${runId}`}
      data-owner={useChatPaneId() ?? "empty"}
    />
  ),
}));
vi.mock("@/components/chat/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => <div>{content}</div>,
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
  window.__NATIVE__ = undefined;
  useConversationStore.setState({ currentConversationId: "c1" });
  useExecutionStore.setState({ byId: {} });
  useExecutionStore.getState().startExecution(plan, MID);
  useExecutionStore.getState().recordFrame(started("agent-1", "run-1"), MID);
  useExecutionStore.getState().recordFrame(started("agent-2", "run-2", 2), MID);
  useSidePanelStore.setState({
    open: true,
    width: 400,
    tabs: [],
    activeTabId: WORKSPACE_TAB_ID,
    floats: [],
    focusSurface: { type: "dock" },
    changesOpen: false,
    changesFocusMessageId: null,
    workspaceConversationId: undefined,
    activityConversationId: undefined,
    activitySection: "activity",
    changesConversationId: undefined,
    dismissedContexts: new Set(),
    pendingBadge: 0,
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  window.__NATIVE__ = undefined;
});

describe("SidePanel docked run mount", () => {
  it("renders the docked run under the captured owner, not page focus", async () => {
    renderPanel();
    act(() =>
      useSidePanelStore
        .getState()
        .showRunDetail(MID, "run-1", "Worker", "task-owner"),
    );
    expect(
      (await screen.findByTestId("run-body-run-1")).getAttribute("data-owner"),
    ).toBe("task-owner");
  });

  it("renders fixed workspace and changes bodies under their captured owners", async () => {
    renderPanel();
    act(() => useSidePanelStore.getState().showWorkspace("task-owner"));
    expect((await screen.findByTestId("workspace-owner")).textContent).toBe(
      "task-owner",
    );
    act(() => useSidePanelStore.getState().showChanges(null, "task-owner"));
    expect((await screen.findByTestId("changes-owner")).textContent).toBe(
      "task-owner",
    );
  });

  it("releases fixed workspace ownership when the page conversation changes", async () => {
    renderPanel();
    act(() => useSidePanelStore.getState().showWorkspace("task-owner"));
    act(() => useConversationStore.setState({ currentConversationId: "c2" }));
    expect((await screen.findByTestId("workspace-owner")).textContent).toBe(
      "c2",
    );
    expect(
      useSidePanelStore.getState().workspaceConversationId,
    ).toBeUndefined();
  });

  it("reads a docked simple turn from its owner even while another chat is focused", async () => {
    const id = useConversationStore
      .getState()
      .createAssistantMessage("task-owner");
    useConversationStore.setState((s) => ({
      byId: {
        ...s.byId,
        "task-owner": {
          ...s.byId["task-owner"],
          messages: s.byId["task-owner"].messages.map((m) => ({
            ...m,
            content: "owner answer",
          })),
        },
      },
    }));
    renderPanel();
    act(() =>
      useSidePanelStore
        .getState()
        .showSimpleTurnDetail(id, "unloaded-prompt", id, "Turn", "task-owner"),
    );
    expect(await screen.findByText("owner answer")).toBeTruthy();
  });

  it("opens the activity surface without replacing workspace, changes, or detail tabs", () => {
    renderPanel();
    expect(screen.getByRole("button", { name: "活动" })).toBeTruthy();
    act(() => useSidePanelStore.getState().showChanges(null, "task-owner"));
    act(() =>
      useSidePanelStore
        .getState()
        .showRunDetail(MID, "run-1", "Worker", "task-owner"),
    );
    act(() =>
      useSidePanelStore.getState().showActivity("activity", "task-owner"),
    );
    expect(screen.getByTestId("activity-surface")).toBeTruthy();
    const navigation = within(
      screen.getByRole("navigation", { name: "活动面板导航" }),
    );
    expect(navigation.getByRole("button", { name: "活动" })).toBeTruthy();
    expect(navigation.getByRole("button", { name: "统计" })).toBeTruthy();
    expect(navigation.queryByRole("button", { name: "文件" })).toBeNull();
    expect(navigation.queryByRole("button", { name: "改动" })).toBeNull();
    expect(
      useSidePanelStore.getState().tabs.some((tab) => tab.kind === "run"),
    ).toBe(true);
    expect(useSidePanelStore.getState().changesOpen).toBe(true);
  });

  it("shows workspace navigation without a redundant environment header", () => {
    queryClient.setQueryData(workspaceKeys.list, [
      {
        wsId: "conv:task-owner",
        name: "任务项目",
        location: "cloud",
        rootId: null,
        subpath: "fixture/task",
        hasFiles: true,
      },
      {
        wsId: "conv:c1",
        name: "焦点项目",
        location: "cloud",
        rootId: null,
        subpath: "fixture/other",
        hasFiles: true,
      },
    ]);
    renderPanel();
    act(() =>
      useSidePanelStore.getState().showActivity("activity", "task-owner"),
    );
    const navigation = within(
      screen.getByRole("navigation", { name: "活动面板导航" }),
    );
    expect(navigation.queryByRole("button", { name: "编排队列" })).toBeNull();
    expect(navigation.queryByRole("button", { name: "文件" })).toBeNull();
    expect(navigation.queryByRole("button", { name: "统计" })).toBeTruthy();
    expect(screen.queryByTestId("activity-environment")).toBeNull();
    fireEvent.click(navigation.getByRole("button", { name: "统计" }));
    expect(screen.queryByTestId("activity-environment")).toBeNull();
    act(() => useSidePanelStore.getState().showWorkspace("task-owner"));
    // 工作区名/路径不再作为独立头部重复显示（工作区页自己会说明）。
    expect(screen.queryByTestId("activity-environment")).toBeNull();
    expect(screen.queryByText("任务项目")).toBeNull();
    expect(screen.queryByText("焦点项目")).toBeNull();
  });

  it("falls back to activity instead of rendering a second file browser for legacy files section", () => {
    renderPanel();
    act(() => useSidePanelStore.getState().showActivity("files", "task-owner"));
    expect(screen.getByTestId("activity-surface")).toBeTruthy();
    expect(screen.queryByText("正在打开工作区文件…")).toBeNull();
    expect(
      within(
        screen.getByRole("navigation", { name: "活动面板导航" }),
      ).queryByRole("button", { name: "文件" }),
    ).toBeNull();
  });

  it("mounts only the active run tab body", async () => {
    renderPanel();
    act(() => {
      const panel = useSidePanelStore.getState();
      panel.showRunDetail(MID, "run-1", "甲");
      panel.showRunDetail(MID, "run-2", "乙");
    });
    expect(await screen.findByTestId("run-body-run-2")).toBeTruthy();
    expect(screen.queryByTestId("run-body-run-1")).toBeNull();
  });
});
