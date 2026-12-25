vi.mock("@/services/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

import { api } from "@/services/api";
import * as conversations from "@/services/conversations";
import { beforeEach, describe, expect, it, vi } from "vitest";

const summary = {
  id: "child",
  title: "独立调研",
  updated_at: "2026-12-07T00:00:00Z",
  created_at: "2026-12-07T00:00:00Z",
  message_count: 0,
  parent_conversation_id: "parent",
  side_chat_owner_id: "side-owner",
  folder_id: "project",
};

beforeEach(() => vi.clearAllMocks());

describe("durable conversation relationship adapter", () => {
  it("persists a side chat under its owner without adopting the organization edge", async () => {
    vi.mocked(api.post).mockResolvedValue({
      ...summary,
      parent_conversation_id: null,
      side_chat_saved: false,
    });
    const side = await conversations.createEmptyConversation({
      title: "旁聊",
      sideChatOwnerId: "side-owner",
      clientRequestId: "side-create-once",
    });
    expect(side).toMatchObject({
      id: "child",
      parentConversationId: null,
      sideChatOwnerId: "side-owner",
      sideChatSaved: false,
    });
    expect(api.post).toHaveBeenCalledWith("/v1/conversations", {
      title: "旁聊",
      side_chat_owner_id: "side-owner",
      client_request_id: "side-create-once",
      delegate_mode: false,
    });
    expect(api.get).not.toHaveBeenCalled();
  });

  it("maps saved visibility in the shared metadata cache", async () => {
    vi.mocked(api.get).mockResolvedValue({
      folders: [],
      ungrouped: [{ ...summary, side_chat_saved: true }],
    });
    expect((await conversations.listGrouped()).conversations[0]).toMatchObject({
      sideChatSaved: true,
      id: "child",
    });
  });

  it("saves the existing side chat instead of duplicating a conversation", async () => {
    expect(conversations).toHaveProperty(
      "saveSideChatToSidebar",
      expect.any(Function),
    );
    vi.mocked(api.post).mockResolvedValue({
      ...summary,
      side_chat_saved: true,
    });
    const saved = await conversations.saveSideChatToSidebar("child");
    expect(saved).toMatchObject({
      id: "child",
      sideChatSaved: true,
      sideChatOwnerId: "side-owner",
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(
      "/v1/conversations/child/save-to-sidebar",
    );
  });
  it("keeps parent and side-chat owner distinct in both list projections", async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: [summary] });
    expect((await conversations.listConversations())[0]).toMatchObject({
      parentConversationId: "parent",
      sideChatOwnerId: "side-owner",
      folderId: "project",
    });
    vi.mocked(api.get).mockResolvedValueOnce({
      folders: [],
      ungrouped: [summary],
    });
    expect((await conversations.listGrouped()).conversations[0]).toMatchObject({
      parentConversationId: "parent",
      sideChatOwnerId: "side-owner",
    });
  });

  it("leaves legacy rows unrelated instead of inferring ownership", async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: [{ id: "legacy", title: "历史", updated_at: summary.updated_at }],
    });
    expect((await conversations.listConversations())[0]).toMatchObject({
      parentConversationId: null,
      sideChatOwnerId: null,
    });
  });

  it("persists an empty child with a stable request ID, not a turn or a transcript clone", async () => {
    expect(conversations).toHaveProperty(
      "createEmptyConversation",
      expect.any(Function),
    );
    vi.mocked(api.post).mockResolvedValue(summary);
    const child = await conversations.createEmptyConversation({
      title: "独立调研",
      parentConversationId: "parent",
      clientRequestId: "create-child-once",
    });
    expect(child).toMatchObject({
      id: "child",
      parentConversationId: "parent",
      messageCount: 0,
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/v1/conversations", {
      title: "独立调研",
      parent_conversation_id: "parent",
      client_request_id: "create-child-once",
      delegate_mode: false,
    });
    expect(api.get).not.toHaveBeenCalled();
  });
});
