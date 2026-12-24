// @vitest-environment jsdom
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { queryClient } from "@/lib/queryClient";
import * as delivery from "@/services/conversationDeliveries";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveryMessageAction } from "../DeliveryMessageAction";

vi.mock("@/services/conversationDeliveries", () => ({
  listDeliveryTargets: vi.fn(),
  sendDelivery: vi.fn(),
  readDelivery: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  useAuthStore.getState().setAuthenticated({
    id: "a",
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
});
afterEach(cleanup);
function show(id = "main") {
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatPaneProvider id={id}>
        <DeliveryMessageAction messageId="chosen" />
      </ChatPaneProvider>
    </QueryClientProvider>,
  );
}
const target = {
  id: "peer-a",
  title: "准确目标甲",
  updated_at: "2026-12-21T00:00:00Z",
};
const receipt = {
  source_conversation_id: "main",
  target_conversation_id: "peer-a",
  target_title: "准确目标甲",
  source_message_ids: ["chosen"],
  summary: null,
  content: "服务端组装的内容",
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

it("lists same-workspace targets from the backend and sends the chosen conversation in one call", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  vi.mocked(delivery.sendDelivery).mockResolvedValue(receipt);
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  expect(delivery.listDeliveryTargets).toHaveBeenCalledWith("main");
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  await screen.findByText(/已发送到「准确目标甲」/);
  expect(delivery.sendDelivery).toHaveBeenCalledWith("a", "main", "peer-a", [
    "chosen",
  ]);
  expect(useConversationStore.getState().currentConversationId).toBe(
    "wrong-focus",
  );
});

it("refreshes the receipt until the delivered task reaches its result state", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  vi.mocked(delivery.sendDelivery).mockResolvedValue(receipt);
  vi.mocked(delivery.readDelivery).mockResolvedValue({
    ...receipt,
    status: "completed",
  });
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  await screen.findByText(/已排队/);
  await screen.findByText(/已完成/);
  expect(delivery.readDelivery).toHaveBeenCalledWith("main", "r");
});

it("hides the action when the workspace has no other main conversation", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([]);
  show();
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "发送到其他对话" })).toBeNull();
});

it("keeps a failed send retryable and never navigates the main focus", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  vi.mocked(delivery.sendDelivery)
    .mockRejectedValueOnce(new Error("发送失败，请重试"))
    .mockResolvedValueOnce(receipt);
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "准确目标甲" }));
  await screen.findByText(/已发送到「准确目标甲」/);
  expect(delivery.sendDelivery).toHaveBeenCalledTimes(2);
  expect(useConversationStore.getState().currentConversationId).toBe(
    "wrong-focus",
  );
});

it("discards a late receipt when the pane source changes during the request", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  let release: (value: typeof receipt) => void = () => {};
  vi.mocked(delivery.sendDelivery).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const view = show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <ChatPaneProvider id="peer-a">
        <DeliveryMessageAction messageId="chosen" />
      </ChatPaneProvider>
    </QueryClientProvider>,
  );
  await act(async () => {
    release(receipt);
  });
  expect(screen.queryByText(/已发送到「准确目标甲」/)).toBeNull();
});

it("shows a status-query failure without presenting a stale receipt as current", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  vi.mocked(delivery.sendDelivery).mockResolvedValue(receipt);
  vi.mocked(delivery.readDelivery).mockRejectedValue(new Error("连接超时"));
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  await screen.findByText(/已发送到「准确目标甲」 · 已排队/);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect((await screen.findByRole("alert")).textContent).toContain("连接超时");
  expect(screen.queryByText(/已发送到「准确目标甲」 · 已排队/)).toBeNull();
});

it("does not show a late receipt after changing accounts during the send", async () => {
  vi.mocked(delivery.listDeliveryTargets).mockResolvedValue([target]);
  let release: (value: typeof receipt) => void = () => {};
  vi.mocked(delivery.sendDelivery).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "发送到其他对话" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "准确目标甲" }));
  await act(async () => {
    useAuthStore.getState().setAuthenticated({
      id: "b",
      username: "b",
      displayName: "b",
      email: null,
      emailVerifiedAt: null,
      role: "user",
      avatarUrl: null,
    });
    release(receipt);
  });
  expect(screen.queryByText(/已发送到「准确目标甲」/)).toBeNull();
});
