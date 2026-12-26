// @vitest-environment jsdom
vi.mock("@/services/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
import {
  getConversations,
  upsertConversationFront,
} from "@/hooks/useConversations";
import { queryClient } from "@/lib/queryClient";
import { readSideChatViews, writeSideChatViews } from "@/lib/sideChatViews";
import { api } from "@/services/api";
import { useAuthStore } from "@/stores/auth";
import { getRuntime, useConversationStore } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sideChats from "../sideChats";

const side = {
  id: "side",
  title: "旁聊",
  sideChatOwnerId: "owner",
  sideChatSaved: false,
  updatedAt: "2026-12-07T00:00:00Z",
  messageCount: 0,
  lastMessagePreview: null,
};
const response = {
  id: "side",
  title: "旁聊",
  side_chat_owner_id: "owner",
  side_chat_saved: false,
  updated_at: side.updatedAt,
  created_at: side.updatedAt,
  message_count: 0,
};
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
  queryClient.clear();
  useSidePanelStore.setState({
    tabs: [],
    floats: [],
    activeTabId: "workspace",
  });
  window.localStorage.clear();
  useConversationStore.setState({ currentConversationId: "owner", byId: {} });
  signIn("a");
  vi.clearAllMocks();
});
afterEach(() => queryClient.clear());

describe("side chat commands", () => {
  it("retries one persisted empty create intent without a turn or history clone", async () => {
    expect(sideChats).toHaveProperty("createSideChat", expect.any(Function));
    vi.mocked(api.post)
      .mockRejectedValueOnce(new Error("receipt lost"))
      .mockResolvedValueOnce(response);
    await expect(sideChats.createSideChat("a", "owner")).rejects.toThrow(
      "receipt lost",
    );
    const accepted = vi.mocked(api.post).mock.calls[0]?.[1];
    const created = await sideChats.createSideChat("a", "owner");
    expect(created.id).toBe("side");
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toEqual(accepted);
    expect(accepted).toMatchObject({
      side_chat_owner_id: "owner",
      delegate_mode: false,
      client_request_id: expect.any(String),
    });
    expect(api.get).not.toHaveBeenCalled();
    expect(getConversations().find((row) => row.id === "side")).toMatchObject({
      sideChatSaved: false,
    });
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
    expect(readSideChatViews("a", "owner")).toEqual(["side"]);
    expect(useSidePanelStore.getState().tabs).toContainEqual(
      expect.objectContaining({
        kind: "side-chat",
        conversationId: "side",
        ownerConversationId: "owner",
        accountId: "a",
      }),
    );
  });

  it("close only removes a view; reopening the same side chat preserves its runtime", () => {
    expect(sideChats).toHaveProperty("openSideChatView", expect.any(Function));
    upsertConversationFront(side);
    const messageId = useConversationStore
      .getState()
      .createAssistantMessage("side");
    sideChats.openSideChatView("a", "owner", side);
    const tab = useSidePanelStore
      .getState()
      .tabs.find((row) => row.kind === "side-chat");
    if (!tab) throw new Error("Missing persisted side-chat view");
    useSidePanelStore.getState().closeTab(tab.id);
    expect(readSideChatViews("a", "owner")).toEqual([]);
    expect(
      getRuntime("side").messages.some((row) => row.id === messageId),
    ).toBe(true);
    sideChats.openSideChatView("a", "owner", side);
    expect(
      useSidePanelStore
        .getState()
        .tabs.filter((row) => row.kind === "side-chat"),
    ).toHaveLength(1);
    expect(
      getRuntime("side").messages.some((row) => row.id === messageId),
    ).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("inherits the local container root of a bare local owner", async () => {
    upsertConversationFront({
      ...side,
      id: "owner",
      title: "本机裸聊",
      folderId: null,
      localContainerRootId: "local-container",
    });
    vi.mocked(api.post).mockResolvedValueOnce(response);
    await sideChats.createSideChat("a", "owner");
    expect(api.post).toHaveBeenCalledWith(
      "/v1/conversations",
      expect.objectContaining({
        side_chat_owner_id: "owner",
        local_container_root_id: "local-container",
      }),
    );
  });

  it("keeps project side chats on their inherited folder workspace", async () => {
    upsertConversationFront({
      ...side,
      id: "owner",
      title: "项目对话",
      folderId: "folder-1",
      localContainerRootId: "local-container",
    });
    vi.mocked(api.post).mockResolvedValueOnce(response);
    await sideChats.createSideChat("a", "owner");
    const body = vi.mocked(api.post).mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(body).not.toHaveProperty("local_container_root_id");
  });

  it("restores only known same-owner IDs under the current account", () => {
    expect(sideChats).toHaveProperty(
      "restoreSideChatViews",
      expect.any(Function),
    );
    upsertConversationFront(side);
    upsertConversationFront({
      ...side,
      id: "foreign",
      sideChatOwnerId: "other-owner",
    });
    writeSideChatViews("a", "owner", ["side", "foreign", "missing"]);
    writeSideChatViews("b", "owner", ["account-b"]);
    sideChats.restoreSideChatViews("a", "owner");
    expect(
      useSidePanelStore
        .getState()
        .tabs.filter((row) => row.kind === "side-chat")
        .map((row) => row.conversationId),
    ).toEqual(["side"]);
    sideChats.restoreSideChatViews("b", "owner");
    expect(useSidePanelStore.getState().tabs).toHaveLength(1);
  });

  it("evicts only the oldest view at the dock cap and persists reordered IDs", () => {
    for (let index = 0; index < 13; index++) {
      const row = { ...side, id: `side-${index}` };
      upsertConversationFront(row);
      useConversationStore.getState().createAssistantMessage(row.id);
      sideChats.openSideChatView("a", "owner", row);
    }
    expect(useSidePanelStore.getState().tabs).toHaveLength(12);
    expect(readSideChatViews("a", "owner")).toEqual(
      Array.from({ length: 12 }, (_, i) => `side-${i + 1}`),
    );
    expect(getRuntime("side-0").messages).toHaveLength(1);
    const reversed = [...useSidePanelStore.getState().tabs].reverse();
    useSidePanelStore
      .getState()
      .reorderContentTabs(reversed.map((tab) => tab.id));
    expect(readSideChatViews("a", "owner")).toEqual(
      Array.from({ length: 12 }, (_, i) => `side-${12 - i}`),
    );
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("coalesces overlapping creates and reuses a persisted request after a lost receipt", async () => {
    const { conversationUiSet } = await import("@/lib/uiStorage");
    conversationUiSet("owner", "side-chat-create:a", "persisted-create-id");
    let resolve!: (value: typeof response) => void;
    vi.mocked(api.post).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const first = sideChats.createSideChat("a", "owner");
    const second = sideChats.createSideChat("a", "owner");
    expect(first).toBe(second);
    resolve(response);
    await first;
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({
      client_request_id: "persisted-create-id",
    });
  });

  it("keeps the copied transcript count from the create receipt", async () => {
    upsertConversationFront({
      ...side,
      id: "owner",
      title: "主聊",
      sideChatOwnerId: null,
    });
    vi.mocked(api.post).mockResolvedValueOnce({
      ...response,
      message_count: 2,
      last_message_preview: "主回答",
    });
    const created = await sideChats.createSideChat("a", "owner");
    expect(created.messageCount).toBe(2);
    expect(getConversations().find((row) => row.id === "side")).toMatchObject({
      messageCount: 2,
      lastMessagePreview: "主回答",
    });
  });

  it("creates a side chat for the focused conversation and rejects nested side chats", async () => {
    upsertConversationFront({
      ...side,
      id: "owner",
      title: "主聊",
      sideChatOwnerId: null,
    });
    vi.mocked(api.post).mockResolvedValueOnce(response);
    const created = await sideChats.createSideChatForCurrentConversation();
    expect(created.id).toBe("side");
    expect(api.post).toHaveBeenCalledWith(
      "/v1/conversations",
      expect.objectContaining({ side_chat_owner_id: "owner" }),
    );
    expect(api.patch).not.toHaveBeenCalled();

    upsertConversationFront({
      ...side,
      id: "owner",
      title: "旁聊",
      sideChatOwnerId: "main",
    });
    await expect(
      sideChats.createSideChatForCurrentConversation(),
    ).rejects.toThrow("旁聊内不能再开旁聊");
  });

  it("does not insert a late create response into a different account's cache or dock", async () => {
    expect(sideChats).toHaveProperty("createSideChat", expect.any(Function));
    let resolve!: (value: typeof response) => void;
    vi.mocked(api.post).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const creating = sideChats.createSideChat("a", "owner");
    signIn("b");
    resolve(response);
    await creating;
    expect(useSidePanelStore.getState().tabs).toEqual([]);
    expect(getConversations()).toEqual([]);
  });
});
