// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
  notifyError: vi.fn(),
  startNewConversation: vi.fn(),
  renameMutate: vi.fn(),
  pinMutate: vi.fn(),
  openBeside: vi.fn(),
  archiveMutateAsync: vi.fn(),
  deleteMutateAsync: vi.fn(),
  restoreMutate: vi.fn(),
  unarchiveMutate: vi.fn(),
  exportConversation: vi.fn(),
  copyText: vi.fn(),
  dropConversationRuntime: vi.fn(),
  switchConversation: vi.fn(),
}));

vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [
    {
      id: "c1",
      title: "第一场",
      updatedAt: "2026-12-24T00:00:00Z",
      messageCount: 1,
      lastMessagePreview: null,
    },
    {
      id: "c2",
      title: "第二场",
      updatedAt: "2026-12-24T00:00:00Z",
      messageCount: 1,
      lastMessagePreview: null,
    },
  ],
  useGroupedConversationsSettled: () => true,
  useRenameConversation: () => ({ mutate: mocks.renameMutate }),
  useTogglePin: () => ({ mutate: mocks.pinMutate }),
  useArchiveConversation: () => ({ mutateAsync: mocks.archiveMutateAsync }),
  useDeleteConversation: () => ({ mutateAsync: mocks.deleteMutateAsync }),
  useRestoreConversation: () => ({ mutate: mocks.restoreMutate }),
  useUnarchiveConversation: () => ({ mutate: mocks.unarchiveMutate }),
}));

vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => [],
}));

vi.mock("@/services/conversations", () => ({
  exportConversation: mocks.exportConversation,
}));

vi.mock("@/lib/clipboard", () => ({
  copyText: mocks.copyText,
}));

vi.mock("@/components/conversation/MoveConversationDialog", () => ({
  MoveConversationDialog: () => null,
}));

vi.mock("@/components/sidebar/CreateChildConversationDialog", () => ({
  CreateChildConversationDialog: () => null,
}));

vi.mock("@/lib/useNarrowLayout", () => ({
  useNarrowLayout: () => false,
}));

vi.mock("@/lib/toast", () => ({
  notifyInfo: mocks.notifyInfo,
  notifyWarning: mocks.notifyWarning,
  notifyError: mocks.notifyError,
}));

vi.mock("@/lib/newConversation", () => ({
  startNewConversation: mocks.startNewConversation,
}));

vi.mock("@/lib/conversationSplit", () => ({
  canOpenBeside: () => false,
}));

vi.mock("@/lib/conversationSplitActions", () => ({
  openConversationBeside: mocks.openBeside,
}));

vi.mock("@/stores/conversation", () => ({
  useConversationStore: (
    sel: (state: {
      currentConversationId: string | null;
      byId: object;
      dropConversationRuntime: typeof mocks.dropConversationRuntime;
      switchConversation: typeof mocks.switchConversation;
    }) => unknown,
  ) =>
    sel({
      currentConversationId: null,
      byId: {},
      dropConversationRuntime: mocks.dropConversationRuntime,
      switchConversation: mocks.switchConversation,
    }),
  useConversationGenerating: () => false,
}));

vi.mock("@/stores/conversationSplit", () => ({
  useConversationSplitStore: (
    sel: (state: { split: null; roomFits: boolean }) => unknown,
  ) => sel({ split: null, roomFits: false }),
}));

vi.mock("@/stores/composer", () => ({
  draftKeyFor: (conversationId: string | null) => conversationId ?? "__draft__",
  useComposerDraftStore: {
    getState: () => ({ drafts: {} }),
  },
}));

vi.mock("@/stores/aiAttention", () => ({
  useConversationAwaitingAttention: () => false,
}));

vi.mock("@/stores/aiTurnActivity", () => ({
  conversationSidebarActivityStatus: () => null,
  useAiTurnActivityStore: (sel: (state: { lastDone: null }) => unknown) =>
    sel({ lastDone: null }),
  useConversationCloudRunning: () => false,
  useConversationGraphLive: () => false,
}));

vi.mock("@/stores/interactions", () => ({
  isAwaitingUserEntry: () => false,
  isColdResumeKind: () => false,
  useInteractionStore: (
    sel: (state: { byId: Map<string, never> }) => unknown,
  ) => sel({ byId: new Map<string, never>() }),
}));

vi.mock("@/stores/pausedTurns", () => ({
  usePausedTurnStore: (sel: (state: { pending: never[] }) => unknown) =>
    sel({ pending: [] }),
}));

vi.mock("@/components/ui/tooltip", () => ({
  SimpleTooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  ContextMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    onSelect,
  }: {
    children: ReactNode;
    onSelect?: () => void;
  }) => (
    <button type="button" onClick={onSelect}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => null,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
  }: {
    children: ReactNode;
    onSelect?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => null,
}));

import { ConversationTabBar } from "@/components/layout/ConversationTabBar";
import { __setUiStorageBackendForTests } from "@/lib/uiStorage";
import {
  DRAFT_TAB_ID,
  useConversationTabsStore,
} from "@/stores/conversationTabs";

function memoryBackend() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    keys: () => [...store.keys()],
  };
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderBar(initialPath = "/conversations/c1") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ConversationTabBar />
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  __setUiStorageBackendForTests(memoryBackend());
  useConversationTabsStore.getState().reset();
  mocks.notifyInfo.mockReset();
  mocks.notifyWarning.mockReset();
  mocks.startNewConversation.mockReset();
});

afterEach(() => {
  cleanup();
  useConversationTabsStore.getState().reset();
  __setUiStorageBackendForTests(null);
});

describe("ConversationTabBar", { timeout: 15000 }, () => {
  it("renders tabs, hides close on a single tab, and activates on click", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    renderBar();
    expect(screen.getByRole("tab", { name: /第一场/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /关闭 第一场/ })).toBeNull();

    cleanup();
    store.openConversation("c2", "第二场");
    renderBar("/conversations/c2");
    expect(screen.getByRole("tab", { name: /第二场/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /关闭 第二场/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /第一场/ }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/conversations/c1",
    );
  });

  it("closes the active tab to the MRU tab and offers undo", async () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    store.openConversation("c2", "第二场");
    renderBar("/conversations/c2");
    fireEvent.click(screen.getByRole("button", { name: /关闭 第二场/ }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/conversations/c1",
    );
    expect(mocks.notifyInfo).toHaveBeenCalledTimes(1);
    const options = mocks.notifyInfo.mock.calls[0]?.[1] as {
      action?: { onClick: () => void };
    };
    await act(async () => {
      options.action?.onClick();
    });
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1", "c2"]);
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/conversations/c2",
      ),
    );
  });

  it("creates a new tab or activates an existing draft", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    renderBar("/conversations/c1");
    fireEvent.click(
      screen.getAllByRole("button", { name: "新建标签" })[0] as HTMLElement,
    );
    expect(mocks.startNewConversation).toHaveBeenCalledTimes(1);

    act(() => {
      store.openDraft();
    });
    fireEvent.click(
      screen.getAllByRole("button", { name: "新建标签" })[0] as HTMLElement,
    );
    expect(mocks.startNewConversation).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(useConversationTabsStore.getState().activeTabId).toBe(DRAFT_TAB_ID);
  });

  it("moves focus with arrow keys", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    store.openConversation("c2", "第二场");
    renderBar("/conversations/c1");
    fireEvent.keyDown(screen.getByRole("tablist", { name: "会话标签" }), {
      key: "ArrowRight",
    });
    expect(screen.getByTestId("location").textContent).toBe(
      "/conversations/c2",
    );
  });

  it("removes a tab when its conversation is deleted", async () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("gone", "已删除会话");
    renderBar("/conversations/gone");
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/conversations"),
    );
    expect(screen.queryByRole("tab", { name: /已删除会话/ })).toBeNull();
    expect(useConversationTabsStore.getState().tabs).toEqual([]);
  });

  it("renders pinned tabs as icon-only and unpinned tabs with a title", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    store.openConversation("c2", "第二场");
    store.togglePinned("c1");
    renderBar("/conversations/c1");

    const pinned = screen.getByTestId("conversation-tab-c1");
    expect(pinned.getAttribute("data-tab-pinned")).toBe("true");
    expect(pinned.textContent).not.toContain("第一场");
    expect(pinned.querySelector(".lucide-pin")).toBeTruthy();
    expect(pinned.querySelector(".lucide-laptop")).toBeNull();
    expect(screen.queryByRole("button", { name: /关闭 第一场/ })).toBeNull();

    const unpinned = screen.getByTestId("conversation-tab-c2");
    expect(unpinned.getAttribute("data-tab-pinned")).toBe("false");
    expect(unpinned.textContent).toContain("第二场");
    expect(unpinned.querySelector(".lucide-pin")).toBeNull();
    expect(unpinned.querySelector(".lucide-laptop")).toBeNull();
    expect(screen.getByRole("button", { name: /关闭 第二场/ })).toBeTruthy();
  });

  it("pins a tab from the context menu and exposes the adapted conversation actions", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    store.openConversation("c2", "第二场");
    renderBar("/conversations/c2");

    const pinButtons = screen.getAllByRole("button", { name: /固定标签/ });
    fireEvent.click(pinButtons[pinButtons.length - 1] as HTMLElement);
    expect(useConversationTabsStore.getState().tabs[0]).toMatchObject({
      id: "c2",
      pinned: true,
    });
    expect(
      screen.getAllByRole("button", { name: /移到文件夹/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /归档/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /置顶/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /分享/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /导出 Markdown/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /删除对话/ }).length,
    ).toBeGreaterThan(0);
  });

  it("keeps the title-bar tab strip interactive (no-drag)", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "第一场");
    renderBar();
    expect(screen.getByTestId("conversation-tab-bar").className).toContain(
      "[-webkit-app-region:no-drag]",
    );
  });
});
