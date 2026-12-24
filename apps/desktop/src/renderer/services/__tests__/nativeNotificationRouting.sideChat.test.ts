// @vitest-environment jsdom
import { getConversations } from "@/hooks/useConversations";
import { startNativeNotificationRouting } from "@/services/teamActivityNotifications";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useConversations", () => ({
  getConversations: vi.fn(() => []),
  upsertConversationFront: vi.fn(),
}));

const getConversationsMock = vi.mocked(getConversations);

type ClickHandler = (payload: { conversationId?: string }) => void;
let clickHandler: ClickHandler | null = null;

function row(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    updatedAt: "2026-12-20T00:00:00.000Z",
    messageCount: 0,
    lastMessagePreview: null,
    ...extra,
  };
}

function signIn(id: string) {
  useAuthStore.getState().setAuthenticated({
    id,
    username: id,
    displayName: id,
    email: null,
    emailVerifiedAt: null,
    role: "user",
    avatarUrl: null,
  });
}

beforeEach(() => {
  clickHandler = null;
  (window as unknown as { notificationApi: unknown }).notificationApi = {
    show: vi.fn(),
    onClicked: (cb: ClickHandler) => {
      clickHandler = cb;
      return () => {};
    },
    getPresence: vi.fn(),
    onPresenceChanged: vi.fn(() => () => {}),
  };
  window.localStorage.clear();
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useSidePanelStore.setState({
    open: false,
    tabs: [],
    floats: [],
    activeTabId: "workspace",
  });
  window.location.hash = "#/conversations/other";
  signIn("acct");
  getConversationsMock.mockReturnValue([
    row("owner"),
    row("side", { sideChatOwnerId: "owner", sideChatSaved: false }),
  ]);
});

afterEach(() => {
  (window as unknown as { notificationApi?: unknown }).notificationApi =
    undefined;
});

describe("native notification click routing", () => {
  it("旁聊通知回到主对话并打开右坞旁聊页签", () => {
    const stop = startNativeNotificationRouting();
    expect(clickHandler).toBeTypeOf("function");
    clickHandler?.({ conversationId: "side" });
    stop();

    expect(useConversationStore.getState().currentConversationId).toBe("owner");
    expect(window.location.hash).toBe("#/conversations/owner");
    const state = useSidePanelStore.getState();
    expect(state.open).toBe(true);
    const tab = state.tabs.find((t) => t.kind === "side-chat");
    expect(tab).toMatchObject({
      kind: "side-chat",
      conversationId: "side",
      ownerConversationId: "owner",
      accountId: "acct",
    });
    expect(state.activeTabId).toBe(tab?.id);
  });

  it("已脱离主对话的旁聊按普通对话直达", () => {
    getConversationsMock.mockReturnValue([
      row("owner"),
      row("detached", { sideChatOwnerId: null, sideChatSaved: true }),
    ]);
    const stop = startNativeNotificationRouting();
    clickHandler?.({ conversationId: "detached" });
    stop();

    expect(useConversationStore.getState().currentConversationId).toBe(
      "detached",
    );
    expect(window.location.hash).toBe("#/conversations/detached");
    expect(useSidePanelStore.getState().tabs).toEqual([]);
  });

  it("主对话不在列表时退回旁聊自身，避免落到空壳主对话", () => {
    getConversationsMock.mockReturnValue([
      row("side", { sideChatOwnerId: "missing-owner", sideChatSaved: false }),
    ]);
    const stop = startNativeNotificationRouting();
    clickHandler?.({ conversationId: "side" });
    stop();

    expect(useConversationStore.getState().currentConversationId).toBe("side");
    expect(window.location.hash).toBe("#/conversations/side");
    expect(useSidePanelStore.getState().tabs).toEqual([]);
  });

  it("普通对话通知仍然直达该对话", () => {
    getConversationsMock.mockReturnValue([row("owner"), row("plain")]);
    const stop = startNativeNotificationRouting();
    clickHandler?.({ conversationId: "plain" });
    stop();

    expect(useConversationStore.getState().currentConversationId).toBe("plain");
    expect(window.location.hash).toBe("#/conversations/plain");
  });
});
