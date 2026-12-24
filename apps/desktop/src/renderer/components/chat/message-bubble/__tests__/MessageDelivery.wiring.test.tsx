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

vi.mock("@/services/conversationDeliveries", () => ({
  listDeliveryTargets: vi.fn(),
  sendDelivery: vi.fn(),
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
const target = {
  id: "peer",
  title: "同工作区目标",
  updated_at: "2026-12-21T00:00:00Z",
};
const receipt = {
  source_conversation_id: "main",
  target_conversation_id: "peer",
  target_title: "同工作区目标",
  source_message_ids: ["bubble"],
  summary: null,
  content: "引用资料",
  payload_hash: "hash",
  engine: "cloud" as const,
  local_root_id: null,
  local_subpath: null,
  target_device_id: null,
  request_id: "r",
  status: "queued" as const,
  user_message_id: "u",
  message_id: "m",
  trace_id: "t",
};
beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  useAuthStore.getState().setAuthenticated({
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
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  vi.mocked(delivery.sendDelivery).mockResolvedValue(receipt);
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
it("offers send-to-other-conversation from the real user message chrome", async () => {
  show("main", "user");
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "同工作区目标" }));
  await screen.findByText(/已发送到「同工作区目标」/);
  expect(delivery.sendDelivery).toHaveBeenCalledWith(
    "account",
    "main",
    "peer",
    ["bubble"],
  );
});
it("offers send with the persisted assistant ID, not its bubble ID", async () => {
  show("main", "assistant");
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "同工作区目标" }));
  await screen.findByText(/已发送到「同工作区目标」/);
  expect(delivery.sendDelivery).toHaveBeenCalledWith(
    "account",
    "main",
    "peer",
    ["persisted-assistant"],
  );
  expect(useConversationStore.getState().currentConversationId).toBe(
    "wrong-focus",
  );
});
