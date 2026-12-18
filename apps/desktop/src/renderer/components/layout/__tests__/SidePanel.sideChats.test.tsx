import { TooltipProvider } from "@/components/ui/tooltip";
import {
  getConversations,
  upsertConversationFront,
} from "@/hooks/useConversations";
import { useChatPaneId } from "@/lib/chatPane";
import { queryClient } from "@/lib/queryClient";
import { workspaceKeys } from "@/lib/queryKeys";
import { notifyError } from "@/lib/toast";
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
vi.mock("@/services/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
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
  vi.mocked(api.get)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === "/v1/workspaces") return { data: [] };
      throw new Error(`Unexpected GET request: ${path}`);
    });
  vi.mocked(api.post).mockReset();
  vi.mocked(api.patch).mockReset();
  queryClient.clear();
  queryClient.setQueryData(workspaceKeys.list, []);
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

async function openTabMenu(title = "旁聊一") {
  fireEvent.contextMenu(await screen.findByRole("button", { name: title }));
  return screen.findByRole("menuitem", { name: "Rename side chat" });
}
const detachedReceipt = {
  id: "side",
  title: side.title,
  parent_conversation_id: null,
  side_chat_owner_id: null,
  side_chat_saved: true,
  updated_at: side.updatedAt,
  message_count: 0,
};

// These fail if the real tab has no menu, rename loses rollback, detach only saves
// visibility, or closing the view deletes/cancels the conversation instead.
describe("SidePanel side chat tab menu", () => {
  it("matches the screenshot order and separator on the captured tab", async () => {
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    await openTabMenu();
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Rename side chat", "分离到顶层", "关闭侧边聊天"]);
    const close = screen.getByRole("menuitem", { name: "关闭侧边聊天" });
    expect(close.previousElementSibling?.getAttribute("role")).toBe(
      "separator",
    );
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
  });

  it("renames the same conversation through the normal mutation and updates its tab", async () => {
    vi.mocked(api.patch).mockResolvedValueOnce(undefined);
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    fireEvent.click(await openTabMenu());
    fireEvent.change(await screen.findByRole("textbox", { name: "旁聊名称" }), {
      target: { value: "  新名称  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByRole("button", { name: "新名称" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.patch).toHaveBeenCalledExactlyOnceWith(
      "/v1/conversations/side",
      { title: "新名称" },
    );
    expect(getConversations().find((row) => row.id === "owner")?.title).toBe(
      "主聊",
    );
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
  });

  it("rolls back the title and keeps the rename dialog on request failure", async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(new Error("rename refused"));
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    fireEvent.click(await openTabMenu());
    fireEvent.change(await screen.findByRole("textbox", { name: "旁聊名称" }), {
      target: { value: "不该保存" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith("rename refused"),
    );
    expect(getConversations().find((row) => row.id === "side")?.title).toBe(
      "旁聊一",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByRole("button", { name: "旁聊一" })).toBeTruthy();
  });

  it("detaches the same row to the sidebar without replacing history, config or runtime", async () => {
    vi.mocked(api.post).mockResolvedValueOnce(detachedReceipt);
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    const runtime = useExecutionStore.getState().byId;
    await openTabMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "分离到顶层" }));
    await waitFor(() =>
      expect(useSidePanelStore.getState().tabs).toHaveLength(0),
    );
    expect(api.post).toHaveBeenCalledExactlyOnceWith(
      "/v1/conversations/side/detach-side-chat",
    );
    expect(getConversations().find((row) => row.id === "side")).toMatchObject({
      id: "side",
      parentConversationId: null,
      sideChatOwnerId: null,
      sideChatSaved: true,
      messageCount: 4,
      delegateMode: true,
      lastMessagePreview: "原摘要",
    });
    expect(useExecutionStore.getState().byId).toBe(runtime);
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("keeps the relationship and view after a failed detach", async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new Error("detach refused"));
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    await openTabMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "分离到顶层" }));
    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith("detach refused"),
    );
    expect(
      getConversations().find((row) => row.id === "side")?.sideChatOwnerId,
    ).toBe("owner");
    expect(useSidePanelStore.getState().tabs).toHaveLength(1);
    expect(screen.getByTestId("ordinary-chat-owner").textContent).toBe("side");
  });

  it("closes only the selected side view, preserving the other view and execution stores", async () => {
    renderPanel();
    act(() => {
      openSideChatView("a", "owner", side);
      const second = { ...side, id: "second", title: "另一个旁聊" };
      upsertConversationFront(second);
      openSideChatView("a", "owner", second);
    });
    const runtime = useExecutionStore.getState().byId;
    await openTabMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭侧边聊天" }));
    await waitFor(() =>
      expect(useSidePanelStore.getState().tabs).toHaveLength(1),
    );
    expect(useSidePanelStore.getState().tabs[0]?.id).toContain("second");
    expect(getConversations().find((row) => row.id === "side")).toMatchObject(
      side,
    );
    expect(useExecutionStore.getState().byId).toBe(runtime);
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
    expect(api.post).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("does not roll a late rename failure into another account's cache", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(api.patch).mockReturnValueOnce(
      new Promise((_done, fail) => {
        reject = fail;
      }),
    );
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    fireEvent.click(await openTabMenu());
    fireEvent.change(await screen.findByRole("textbox", { name: "旁聊名称" }), {
      target: { value: "旧账号改名" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    act(() => {
      useAuthStore.getState().setAuthenticated({
        id: "b",
        username: "b",
        displayName: "b",
        email: null,
        emailVerifiedAt: null,
        avatarUrl: null,
        role: "user",
      });
      queryClient.clear();
      upsertConversationFront({ ...side, title: "新账号数据" });
    });
    await act(async () => {
      reject(new Error("late rename"));
    });
    expect(getConversations().find((row) => row.id === "side")?.title).toBe(
      "新账号数据",
    );
  });

  it("does not apply a late detach receipt to another account's cache or tabs", async () => {
    let resolve!: (value: typeof detachedReceipt) => void;
    vi.mocked(api.post).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    renderPanel();
    act(() => openSideChatView("a", "owner", side));
    await openTabMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "分离到顶层" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    act(() => {
      useAuthStore.getState().setAuthenticated({
        id: "b",
        username: "b",
        displayName: "b",
        email: null,
        emailVerifiedAt: null,
        avatarUrl: null,
        role: "user",
      });
      queryClient.clear();
      upsertConversationFront({ ...side, title: "新账号数据" });
    });
    await act(async () => {
      resolve(detachedReceipt);
    });
    expect(getConversations().find((row) => row.id === "side")).toMatchObject({
      title: "新账号数据",
      sideChatOwnerId: "owner",
      sideChatSaved: false,
    });
    expect(useSidePanelStore.getState().tabs).toHaveLength(1);
  });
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
