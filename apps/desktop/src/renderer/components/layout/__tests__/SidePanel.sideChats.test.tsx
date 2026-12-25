import { TooltipProvider } from "@/components/ui/tooltip";
import {
  getConversations,
  upsertConversationFront,
} from "@/hooks/useConversations";
import { useChatPaneId } from "@/lib/chatPane";
import { queryClient } from "@/lib/queryClient";
import { api } from "@/services/api";
import { loadLatestWindow } from "@/services/messages";
import { openSideChatView } from "@/services/sideChats";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import { useSidePanelStore } from "@/stores/sidePanel";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @vitest-environment jsdom
import { SidePanel } from "../SidePanel";

const leases = vi.hoisted(() => ({
  retained: [] as string[],
  released: [] as string[],
}));
vi.mock("@/services/api", () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("@/services/messages", () => ({
  loadLatestWindow: vi.fn(async () => true),
}));
vi.mock("@/services/turns/conversationFollow", () => ({
  retainConversationFollow: (id: string) => {
    leases.retained.push(id);
    return () => leases.released.push(id);
  },
}));
vi.mock("@/components/chat/ChatView", () => ({
  ChatView: () => (
    <div data-testid="ordinary-chat-owner">{useChatPaneId()}</div>
  ),
}));
vi.mock("@/lib/narrowLayout", () => ({
  useNarrowLayoutState: () => ({ isNarrow: false }),
}));
vi.mock("@/components/workspace/WorkspacePanel", () => ({
  WorkspaceMode: () => <div>workspace body</div>,
}));
vi.mock("@/components/workspace/ConversationChangesPanel", () => ({
  ConversationChangesPanel: () => null,
}));
vi.mock("@/components/workspace/BrowserPanel", () => ({
  BrowserPanel: () => null,
}));
vi.mock("@/components/workspace/BrowserLivePanel", () => ({
  useBrowserRegion: () => ({ show: false }),
}));
vi.mock("@/components/terminal/TerminalPanel", () => ({
  TerminalPanelBody: () => null,
  useTerminalRegion: () => ({ show: false }),
}));
vi.mock("@/components/layout/FileTabSurface", () => ({
  FileTabSurface: () => null,
}));
vi.mock("@/components/layout/DesktopFloatWindowBridge", () => ({
  closeOsFloatWindowsForTabs: () => undefined,
}));
vi.mock("@/lib/toast", () => ({ notifyError: vi.fn() }));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
const side = {
  id: "side",
  title: "旁聊一",
  sideChatOwnerId: "owner",
  sideChatSaved: false,
  updatedAt: "2026-12-07T00:00:00Z",
  messageCount: 4,
  lastMessagePreview: "原摘要",
  delegateMode: true,
};
function renderPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SidePanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  queryClient.clear();
  useSidePanelStore.setState({
    open: true,
    tabs: [],
    floats: [],
    activeTabId: "workspace",
    changesOpen: false,
  });
  window.localStorage.clear();
  useConversationStore.setState({ currentConversationId: "owner", byId: {} });
  useExecutionStore.setState({ byId: {} });
  useAuthStore.getState().setAuthenticated({
    id: "a",
    username: "a",
    displayName: "a",
    email: null,
    emailVerifiedAt: null,
    avatarUrl: null,
    role: "user",
  });
  upsertConversationFront({
    ...side,
    id: "owner",
    title: "主聊",
    sideChatOwnerId: null,
  });
  upsertConversationFront(side);
  leases.retained.length = 0;
  leases.released.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  useAuthStore.getState().setUnauthenticated();
});

describe("SidePanel ordinary side chat wiring", () => {
  it("offers create and reopen from the real dock menu without changing page focus", async () => {
    renderPanel();
    fireEvent.keyDown(screen.getByRole("button", { name: "新建标签" }), {
      key: "ArrowDown",
    });
    expect(
      await screen.findByRole("menuitem", { name: "新建旁聊" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "打开旁聊：旁聊一" }));
    expect(await screen.findByTestId("ordinary-chat-owner")).toHaveProperty(
      "textContent",
      "side",
    );
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
  });

  it("hydrates and follows the captured side, releasing only its view on hide", async () => {
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    expect(await screen.findByTestId("ordinary-chat-owner")).toHaveProperty(
      "textContent",
      "side",
    );
    await waitFor(() => expect(leases.retained).toContain("side"));
    expect(loadLatestWindow).toHaveBeenCalledWith("side");
    act(() => useSidePanelStore.getState().closePanel());
    expect(leases.released).toEqual(["side"]);
    expect(getConversations().find((row) => row.id === "side")).toBeDefined();
    act(() => useSidePanelStore.getState().openPanel());
    expect(await screen.findByTestId("ordinary-chat-owner")).toHaveProperty(
      "textContent",
      "side",
    );
  });

  it("hides another owner's and account's views without destroying their references", async () => {
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    expect(await screen.findByTestId("ordinary-chat-owner")).toBeTruthy();
    act(() =>
      useConversationStore.setState({ currentConversationId: "other" }),
    );
    expect(screen.queryByTestId("ordinary-chat-owner")).toBeNull();
    expect(useSidePanelStore.getState().tabs).toHaveLength(1);
    act(() =>
      useConversationStore.setState({ currentConversationId: "owner" }),
    );
    expect(await screen.findByTestId("ordinary-chat-owner")).toBeTruthy();
    act(() => useAuthStore.getState().setUnauthenticated());
    expect(screen.queryByTestId("ordinary-chat-owner")).toBeNull();
  });

  it("saves the same row without replacing counted history or target config", async () => {
    vi.mocked(api.post).mockResolvedValueOnce({
      id: "side",
      title: side.title,
      side_chat_owner_id: "owner",
      side_chat_saved: true,
      message_count: 0,
      updated_at: side.updatedAt,
    });
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    fireEvent.click(await screen.findByRole("button", { name: "保存到左侧" }));
    await waitFor(() =>
      expect(
        getConversations().find((row) => row.id === "side")?.sideChatSaved,
      ).toBe(true),
    );
    expect(getConversations().find((row) => row.id === "side")).toMatchObject({
      messageCount: 4,
      delegateMode: true,
      lastMessagePreview: "原摘要",
    });
    expect(api.post).toHaveBeenCalledWith(
      "/v1/conversations/side/save-to-sidebar",
    );
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
  });
});
