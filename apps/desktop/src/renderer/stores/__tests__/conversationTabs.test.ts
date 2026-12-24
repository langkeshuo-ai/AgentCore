import { __setUiStorageBackendForTests, uiGet } from "@/lib/uiStorage";
import {
  DRAFT_TAB_ID,
  switchConversationTabByDigit,
  useConversationTabsStore,
} from "@/stores/conversationTabs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

beforeEach(() => {
  __setUiStorageBackendForTests(memoryBackend());
  useConversationTabsStore.getState().reset();
});

afterEach(() => {
  useConversationTabsStore.getState().reset();
  __setUiStorageBackendForTests(null);
});

describe("conversationTabs store", () => {
  it("opens a conversation tab once and activates it on repeat", () => {
    const store = useConversationTabsStore.getState();
    expect(store.openConversation("c1", "第一场")).toBe("c1");
    expect(store.openConversation("c2", "第二场")).toBe("c2");
    expect(store.openConversation("c1")).toBe("c1");
    const state = useConversationTabsStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["c1", "c2"]);
    expect(state.activeTabId).toBe("c1");
    expect(state.mru[0]).toBe("c1");
  });

  it("reuses the single draft tab and adopts it on first send", () => {
    const store = useConversationTabsStore.getState();
    expect(store.openDraft()).toBe(DRAFT_TAB_ID);
    expect(store.openDraft()).toBe(DRAFT_TAB_ID);
    expect(useConversationTabsStore.getState().tabs).toHaveLength(1);

    store.adoptDraft("c-new", "新会话标题");
    const state = useConversationTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({
      id: "c-new",
      conversationId: "c-new",
      title: "新会话标题",
    });
    expect(state.activeTabId).toBe("c-new");
    expect(state.mru[0]).toBe("c-new");
  });

  it("closes to the most recently used tab and restores from the closed stack", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.activateTab("c2");
    store.activateTab("c3");

    const closed = useConversationTabsStore.getState().closeTab("c3");
    expect(closed).toMatchObject({ wasActive: true, nextActiveId: "c2" });
    expect(useConversationTabsStore.getState().activeTabId).toBe("c2");
    expect(useConversationTabsStore.getState().closedStack[0]?.id).toBe("c3");

    const restored = useConversationTabsStore.getState().restoreClosed();
    expect(restored?.id).toBe("c3");
    expect(useConversationTabsStore.getState().activeTabId).toBe("c3");
    expect(useConversationTabsStore.getState().closedStack).toHaveLength(0);
  });

  it("closes others and right tabs while keeping the target active", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.openConversation("c4", "四");

    const right = useConversationTabsStore.getState().closeRight("c2");
    expect(right.map((tab) => tab.id)).toEqual(["c3", "c4"]);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1", "c2"]);

    const others = useConversationTabsStore.getState().closeOthers("c2");
    expect(others.map((tab) => tab.id)).toEqual(["c1"]);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c2"]);
    expect(useConversationTabsStore.getState().activeTabId).toBe("c2");
  });

  it("pins tabs to the front and keeps pinned tabs when closing others", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.togglePinned("c2");
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c2", "c1", "c3"]);
    expect(useConversationTabsStore.getState().tabs[0]?.pinned).toBe(true);

    const closed = useConversationTabsStore.getState().closeOthers("c3");
    expect(closed.map((tab) => tab.id)).toEqual(["c1"]);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c2", "c3"]);

    store.togglePinned("c2");
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c2", "c3"]);
    store.togglePinned("c3");
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c3", "c2"]);
  });

  it("closes unpinned tabs to the left without closing pinned tabs", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.togglePinned("c1");
    const closed = useConversationTabsStore.getState().closeLeft("c3");
    expect(closed.map((tab) => tab.id)).toEqual(["c2"]);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1", "c3"]);
  });

  it("reorders tabs by id", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.reorderTabs("c3", 0);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c3", "c1", "c2"]);
  });

  it("persists tabs, active tab, MRU and closed stack", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.closeTab("c2");
    const persisted = uiGet<{
      tabs: { id: string }[];
      activeTabId: string;
      mru: string[];
      closedStack: { id: string }[];
    }>("conversation-tabs");
    expect(persisted?.tabs.map((tab) => tab.id)).toEqual(["c1"]);
    expect(persisted?.activeTabId).toBe("c1");
    expect(persisted?.mru).toEqual(["c1"]);
    expect(persisted?.closedStack.map((tab) => tab.id)).toEqual(["c2"]);
  });

  it("switches tabs by digit and navigates to the tab path", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    const navigate = vi.fn();
    expect(switchConversationTabByDigit("2", navigate)).toBe(true);
    expect(useConversationTabsStore.getState().activeTabId).toBe("c2");
    expect(navigate).toHaveBeenCalledWith("/conversations/c2");
    expect(switchConversationTabByDigit("9", navigate)).toBe(false);
  });

  it("removes a deleted conversation without adding it to the closed stack", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    const removed = useConversationTabsStore
      .getState()
      .removeConversation("c2");
    expect(removed?.wasActive).toBe(true);
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1"]);
    expect(useConversationTabsStore.getState().closedStack).toHaveLength(0);
  });

  it("inserts a new tab right after the active tab", () => {
    const store = useConversationTabsStore.getState();
    store.openConversation("c1", "一");
    store.openConversation("c2", "二");
    store.openConversation("c3", "三");
    store.activateTab("c1");
    store.openDraft();
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1", DRAFT_TAB_ID, "c2", "c3"]);

    store.activateTab("c2");
    store.openConversation("c4", "四");
    expect(
      useConversationTabsStore.getState().tabs.map((tab) => tab.id),
    ).toEqual(["c1", DRAFT_TAB_ID, "c2", "c4", "c3"]);
  });
});
