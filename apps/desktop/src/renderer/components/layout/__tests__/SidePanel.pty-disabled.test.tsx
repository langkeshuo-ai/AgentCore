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
  waitFor,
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
vi.mock("@/components/terminal/TerminalPanel", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/terminal/TerminalPanel")
  >()),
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

vi.mock("@/components/terminal/XtermView", () => ({
  XtermView: ({
    output,
    onData,
    onResize,
  }: {
    output: string;
    onData: (data: string) => void;
    onResize: (cols: number, rows: number) => void;
  }) => (
    <div>
      <pre>{output}</pre>
      <button type="button" onClick={() => onData("input")}>
        fixture input
      </button>
      <button type="button" onClick={() => onResize(90, 30)}>
        fixture resize
      </button>
    </div>
  ),
}));
vi.mock("@/services/sidecarRouting", () => ({
  resolveConversationLocalTarget: vi
    .fn()
    .mockResolvedValue({ rootId: "root", subpath: "" }),
}));
import { TerminalPanelBody } from "@/components/terminal/TerminalPanel";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { resolveConversationLocalTarget } from "@/services/sidecarRouting";
import { useBackgroundProcessStore } from "@/stores/backgroundProcesses";
import { useUserTerminalStore } from "@/stores/userTerminals";

beforeEach(() => {
  vi.mocked(resolveConversationLocalTarget).mockResolvedValue({
    rootId: "root",
    subpath: "",
  });
  useBackgroundProcessStore.setState({ byConversation: {}, subscribed: true });
  useUserTerminalStore.setState({ byConversation: {}, subscribed: true });
  vi.spyOn(
    useBackgroundProcessStore.getState(),
    "hydrateConversation",
  ).mockResolvedValue();
  vi.spyOn(
    useUserTerminalStore.getState(),
    "hydrateConversation",
  ).mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());

describe("PTY creation disabled in UI", () => {
  it("omits terminal and file from the new-tab menu while keeping browser", async () => {
    renderPanel();
    fireEvent.pointerDown(screen.getByRole("button", { name: "新建标签" }), {
      button: 0,
      ctrlKey: false,
    });
    await waitFor(() =>
      expect(screen.queryByRole("menuitem", { name: "浏览器" })).not.toBeNull(),
    );
    expect(screen.queryByRole("menuitem", { name: "文件" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "终端" })).toBeNull();
  });

  it("never offers new PTY even with an authorized local target", async () => {
    await act(async () => {
      render(
        <ChatPaneProvider id="c1">
          <TerminalPanelBody />
        </ChatPaneProvider>,
      );
    });
    expect(screen.queryByRole("button", { name: "新开终端" })).toBeNull();
    expect(screen.queryByText("点 + 打开终端")).toBeNull();
  });

  it("keeps existing terminal output, input, resize and close", async () => {
    useUserTerminalStore.setState({
      byConversation: {
        c1: [
          {
            session_id: "legacy",
            conversation_id: "c1",
            name: "legacy shell",
            shell: "bash",
            index: 1,
            status: "running",
            started_at: new Date().toISOString(),
            output: "saved output",
          },
        ],
      },
    });
    const input = vi
      .spyOn(useUserTerminalStore.getState(), "writeInput")
      .mockImplementation(() => {});
    const resize = vi
      .spyOn(useUserTerminalStore.getState(), "resize")
      .mockImplementation(() => {});
    const kill = vi
      .spyOn(useUserTerminalStore.getState(), "killSession")
      .mockResolvedValue(true);
    await act(async () => {
      render(
        <ChatPaneProvider id="c1">
          <TerminalPanelBody />
        </ChatPaneProvider>,
      );
    });
    expect(screen.queryByText("saved output")).not.toBeNull();
    fireEvent.click(screen.getByText("fixture input"));
    fireEvent.click(screen.getByText("fixture resize"));
    expect(input).toHaveBeenCalledWith("legacy", "input");
    expect(resize).toHaveBeenCalledWith("legacy", 90, 30);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "关闭终端" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "终止" })),
    );
    expect(kill).toHaveBeenCalledWith("legacy");
    expect(screen.queryByRole("button", { name: "新开终端" })).toBeNull();
  });
});
