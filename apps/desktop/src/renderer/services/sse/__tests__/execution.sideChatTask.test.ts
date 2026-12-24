import { conversationKeys } from "@/lib/queryKeys";
import { handleExecutionEvent } from "@/services/sse/handlers/execution";
import { useConversationStore } from "@/stores/conversation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invalidateQueries, getConversations, openSideChatView } = vi.hoisted(
  () => ({
    invalidateQueries: vi.fn(async () => undefined),
    getConversations: vi.fn(),
    openSideChatView: vi.fn(),
  }),
);

vi.mock("@/lib/queryClient", () => ({
  queryClient: { invalidateQueries },
}));
vi.mock("@/hooks/useConversations", () => ({ getConversations }));
vi.mock("@/services/sideChats", () => ({ openSideChatView }));
vi.mock("@/stores/auth", () => ({
  useAuthStore: { getState: () => ({ user: { id: "acct-1" } }) },
}));

const CID = "conv-side-chat-task";

beforeEach(() => {
  vi.clearAllMocks();
  useConversationStore.setState({ currentConversationId: null, byId: {} });
  useConversationStore.getState().switchConversation(CID);
  useConversationStore.getState().addMessage({
    id: "u1",
    role: "user",
    content: "go",
    createdAt: "",
    executionId: null,
    isStreaming: false,
  });
  useConversationStore.getState().createAssistantMessage(CID);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tool_use_end side_chat_task display", () => {
  it("refreshes the list and opens the linked side chat tab", async () => {
    const side = { id: "side-1", sideChatOwnerId: CID, title: "旁聊" };
    getConversations.mockReturnValue([side]);
    handleExecutionEvent(
      {
        type: "tool_use_end",
        timestamp: "",
        payload: {
          tool_call_id: "tc-side",
          tool_name: "side_chat_task",
          result: "已开旁聊并交办任务",
          status: "success",
          display: {
            kind: "side_chat_task",
            conversation_id: "side-1",
            title: "旁聊",
            status: "started",
          },
        },
      },
      { conversationId: CID, source: "server" },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: conversationKeys.grouped,
    });
    expect(openSideChatView).toHaveBeenCalledWith("acct-1", CID, side, {
      activate: true,
      reveal: true,
    });
  });

  it("ignores failed or unrelated tool results", async () => {
    handleExecutionEvent(
      {
        type: "tool_use_end",
        timestamp: "",
        payload: {
          tool_call_id: "tc-other",
          tool_name: "read_conversation",
          result: "{}",
          status: "success",
          display: { kind: "side_chat_task", conversation_id: "side-1" },
        },
      },
      { conversationId: CID, source: "server" },
    );
    await Promise.resolve();
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(openSideChatView).not.toHaveBeenCalled();
  });
});
