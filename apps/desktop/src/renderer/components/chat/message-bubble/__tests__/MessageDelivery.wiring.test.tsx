// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { queryClient } from "@/lib/queryClient";
import * as delivery from "@/services/conversationDeliveries";
import { useAuthStore } from "@/stores/auth";
import { type Message, useConversationStore } from "@/stores/conversation";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssistantMessageFooter } from "../AssistantMessageFooter";
import { UserMessage } from "../UserMessage";

vi.mock("@/hooks/useConversations", async (original) => ({
  ...(await original<typeof import("@/hooks/useConversations")>()),
  useConversations: () => [
    { id: "main", title: "主会话" },
    { id: "side", title: "旁聊", sideChatOwnerId: "main" },
  ],
}));
vi.mock("@/services/conversationDeliveries", () => ({
  previewDelivery: vi.fn(),
  confirmDelivery: vi.fn(),
  readDelivery: vi.fn(),
}));
vi.mock("@/hooks/useConversationFileSource", () => ({
  useConversationFileSourceState: () => ({ source: null, pending: false }),
}));
vi.mock("@/services/turns", () => ({ runRegenerate: vi.fn() }));
const message: Message = {
  id: "bubble",
  role: "user",
  content: "选定内容",
  createdAt: "2026-12-07T00:00:00Z",
  executionId: null,
  isStreaming: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  useAuthStore
    .getState()
    .setAuthenticated({
      id: "account",
      username: "a",
      displayName: "a",
      email: null,
      emailVerifiedAt: null,
      role: "user",
      avatarUrl: null,
    });
  useConversationStore.setState({
    currentConversationId: "wrong-focus",
    byId: {},
  });
  vi.mocked(delivery.previewDelivery).mockResolvedValue({
    source_conversation_id: "main",
    target_conversation_id: "side",
    source_message_ids: ["bubble"],
    target_title: "旁聊",
    summary: null,
    content: "引用资料",
    payload_hash: "hash",
    engine: "cloud",
    local_root_id: null,
    local_subpath: null,
    target_device_id: null,
  });
});
afterEach(cleanup);
function show(pane: string, role: "user" | "assistant") {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ChatPaneProvider id={pane}>
            {role === "user" ? (
              <UserMessage message={message} />
            ) : (
              <AssistantMessageFooter
                message={{
                  ...message,
                  role,
                  serverMessageId: "persisted-assistant",
                }}
                captainContext={[]}
                costText={null}
                onRegenerate={() => {}}
                showRegenerate={false}
              />
            )}
          </ChatPaneProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
it("offers main-to-side delivery from the real user message chrome", async () => {
  show("main", "user");
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  await screen.findByText("引用资料");
  expect(delivery.previewDelivery).toHaveBeenCalledWith(
    "main",
    "side",
    ["bubble"],
    null,
  );
  expect(delivery.confirmDelivery).not.toHaveBeenCalled();
});
it("offers side-to-main delivery with the persisted assistant ID, not its bubble ID", async () => {
  show("side", "assistant");
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  await screen.findByText("引用资料");
  expect(delivery.previewDelivery).toHaveBeenCalledWith(
    "side",
    "main",
    ["persisted-assistant"],
    null,
  );
  expect(useConversationStore.getState().currentConversationId).toBe(
    "wrong-focus",
  );
});
