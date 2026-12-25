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
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveryMessageAction } from "../DeliveryMessageAction";

vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [
    { id: "main", title: "主会话" },
    { id: "side-a", title: "准确旁聊甲", sideChatOwnerId: "main" },
    { id: "foreign", title: "不能串台的旁聊", sideChatOwnerId: "other" },
  ],
}));
vi.mock("@/services/conversationDeliveries", () => ({
  previewDelivery: vi.fn(),
  confirmDelivery: vi.fn(),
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
const preview = {
  source_conversation_id: "main",
  target_conversation_id: "side-a",
  target_title: "准确旁聊甲",
  source_message_ids: ["chosen"],
  summary: null,
  content: "服务端预览的准确内容",
  payload_hash: "hash",
  engine: "cloud" as const,
  local_root_id: null,
  local_subpath: null,
  target_device_id: null,
};

it("shows the actual target and selected message preview before any explicit delivery", async () => {
  vi.mocked(delivery.previewDelivery).mockResolvedValue(preview);
  show();
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  expect(screen.getByRole("option", { name: "准确旁聊甲" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "不能串台的旁聊" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  await screen.findByText("服务端预览的准确内容");
  expect(delivery.previewDelivery).toHaveBeenCalledWith(
    "main",
    "side-a",
    ["chosen"],
    null,
  );
  expect(delivery.confirmDelivery).not.toHaveBeenCalled();
  expect(screen.getByText(/准确旁聊甲/, { selector: "p" })).toBeTruthy();
});

it("requires confirmation, keeps a failed intent retryable and never navigates the main focus", async () => {
  vi.mocked(delivery.previewDelivery).mockResolvedValue(preview);
  vi.mocked(delivery.confirmDelivery)
    .mockRejectedValueOnce(new Error("回执未知"))
    .mockResolvedValueOnce({
      ...preview,
      request_id: "r",
      status: "queued",
      user_message_id: "u",
      message_id: "m",
      trace_id: "t",
      target_device_id: null,
    });
  show();
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  await screen.findByText("服务端预览的准确内容");
  fireEvent.click(screen.getByRole("button", { name: "确认投递" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "查询并重试" }));
  await screen.findByText("已排队");
  expect(delivery.confirmDelivery).toHaveBeenNthCalledWith(1, "a", preview);
  expect(delivery.confirmDelivery).toHaveBeenNthCalledWith(2, "a", preview);
  expect(useConversationStore.getState().currentConversationId).toBe(
    "wrong-focus",
  );
});

it("offers only the real owner as a side-to-main target", async () => {
  show("side-a");
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  await waitFor(() =>
    expect(screen.getByRole("option", { name: "主会话" })).toBeTruthy(),
  );
  expect(screen.queryByRole("option", { name: "准确旁聊甲" })).toBeNull();
});

it("discards an old preview when the pane source changes during the request", async () => {
  let release: (value: typeof preview) => void = () => {};
  vi.mocked(delivery.previewDelivery).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const view = show();
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <ChatPaneProvider id="side-a">
        <DeliveryMessageAction messageId="chosen" />
      </ChatPaneProvider>
    </QueryClientProvider>,
  );
  await act(async () => {
    release(preview);
  });
  expect(screen.queryByText("服务端预览的准确内容")).toBeNull();
  expect(screen.queryByRole("button", { name: "确认投递" })).toBeNull();
});

it("does not show a late receipt after changing accounts during a status query", async () => {
  vi.mocked(delivery.previewDelivery).mockResolvedValue(preview);
  const receipt = {
    ...preview,
    request_id: "r",
    status: "queued" as const,
    user_message_id: "u",
    message_id: "m",
    trace_id: "t",
  };
  vi.mocked(delivery.confirmDelivery).mockResolvedValue(receipt);
  let release: (value: delivery.DeliveryReceipt) => void = () => {};
  vi.mocked(delivery.readDelivery).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  show();
  fireEvent.click(screen.getByRole("button", { name: "投递所选消息" }));
  fireEvent.click(screen.getByRole("button", { name: "预览投递" }));
  await screen.findByText("服务端预览的准确内容");
  fireEvent.click(screen.getByRole("button", { name: "确认投递" }));
  await screen.findByText("已排队");
  fireEvent.click(screen.getByRole("button", { name: "查询状态" }));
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
    release({ ...receipt, status: "completed" });
  });
  expect(screen.queryByText("已完成")).toBeNull();
  expect(screen.queryByText("服务端预览的准确内容")).toBeNull();
});
