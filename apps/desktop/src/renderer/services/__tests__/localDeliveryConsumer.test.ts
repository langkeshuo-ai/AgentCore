import { queryClient } from "@/lib/queryClient";
import { conversationKeys } from "@/lib/queryKeys";
import { filterTimelineMessages } from "@/lib/sideChatMaterial";
import { api } from "@/services/api";
import * as deliveryConsumer from "@/services/localDeliveryConsumer";
import {
  resetSidecarRoutingForTests,
  setActiveSidecarTurn,
} from "@/services/sidecarRouting";
import { useAuthStore } from "@/stores/auth";
import { getRuntime, useConversationStore } from "@/stores/conversation";
import { useQueuedTurnsStore } from "@/stores/queuedTurns";
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/services/api", async (original) => {
  const actual = await original<typeof import("@/services/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});
vi.mock("@/services/deviceIdentity", () => ({
  getDeviceId: vi.fn(async () => "owner-device"),
}));
vi.mock("@/services/turns/stream", () => ({
  sendTurn: vi.fn(async () => ({ unstartedRefusal: false })),
}));
vi.mock("@/services/fulfillStream", () => ({
  onFulfillFrame: vi.fn(() => () => {}),
}));
vi.mock("@/services/sidecarRouting", async (original) => ({
  ...(await original<typeof import("@/services/sidecarRouting")>()),
  resolveNewTurnBind: vi.fn(async () => ({
    kind: "live",
    rootId: "owned-root",
    subpath: "target",
  })),
}));
vi.mock("@/services/conversations", () => ({ listGrouped: vi.fn() }));

const accepted = {
  source_conversation_id: "main",
  target_conversation_id: "side",
  target_title: "旁聊",
  source_message_ids: ["source"],
  summary: null,
  content: "confirmed ordinary user content",
  payload_hash: "hash",
  engine: "sidecar",
  local_root_id: "owned-root",
  local_subpath: "target",
  target_device_id: "owner-device",
  request_id: "request",
  status: "accepted",
  user_message_id: "fixed-user",
  message_id: "fixed-assistant",
  trace_id: "a".repeat(32),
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
function consumer() {
  return deliveryConsumer;
}
beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  signIn("account");
  resetSidecarRoutingForTests();
  useQueuedTurnsStore.setState({ byConversation: {} });
  queryClient.setQueryData(conversationKeys.grouped, {
    folders: [],
    conversations: [{ id: "side" }],
  });
  useConversationStore.setState({
    currentConversationId: "unrelated-focus",
    byId: {},
  });
  vi.mocked(api.get).mockResolvedValue([accepted]);
  vi.mocked(api.post).mockResolvedValue({ ...accepted, status: "processing" });
});

it("claims once and uses the target's normal send with the accepted identity, never a draft", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  await consumeLocalDeliveries("account");
  expect(api.post).toHaveBeenCalledWith(
    "/v1/conversations/main/deliveries/request/claim",
    {
      payload_hash: "hash",
      local_root_id: "owned-root",
      local_subpath: "target",
    },
  );
  expect(sendTurn).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "side",
      content: accepted.content,
      optimisticUserId: "fixed-user",
      delivery: "queue",
      acceptedLocalTurn: {
        rootId: "owned-root",
        subpath: "target",
        messageId: "fixed-assistant",
        traceId: "a".repeat(32),
      },
    }),
  );
  const inserted = getRuntime("side").messages.find(
    (m) => m.id === "fixed-user",
  );
  expect(inserted?.content).toBe(accepted.content);
  expect(inserted).toBeDefined();
  expect(filterTimelineMessages(inserted ? [inserted] : [], new Set())).toEqual(
    [],
  );
  expect(useConversationStore.getState().currentConversationId).toBe(
    "unrelated-focus",
  );
  expect(api.post).toHaveBeenCalledTimes(1); // A resolved send is not proof of completion.
});

it("does not dispatch or retry a claim whose commit receipt was lost", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  vi.mocked(api.post).mockRejectedValueOnce(new Error("receipt lost"));
  await consumeLocalDeliveries("account");
  expect(sendTurn).not.toHaveBeenCalled();
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("does not claim a target owned by another install or a changed local binding", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { resolveNewTurnBind } = await import("@/services/sidecarRouting");
  const { sendTurn } = await import("@/services/turns/stream");
  vi.mocked(api.get).mockResolvedValueOnce([
    { ...accepted, target_device_id: "other-device" },
  ]);
  await consumeLocalDeliveries("account");
  vi.mocked(resolveNewTurnBind).mockResolvedValueOnce({
    kind: "live",
    rootId: "other-root",
    subpath: "target",
  });
  await consumeLocalDeliveries("account");
  expect(api.post).not.toHaveBeenCalled();
  expect(sendTurn).not.toHaveBeenCalled();
});

it("stops after an account change while the claim is in flight", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  vi.mocked(api.post).mockImplementationOnce(async () => {
    signIn("other");
    return { ...accepted, status: "processing" };
  });
  await consumeLocalDeliveries("account");
  expect(sendTurn).not.toHaveBeenCalled();
  expect(useConversationStore.getState().byId).toEqual({});
});

it.each([
  { request_id: "wrong-request" },
  { payload_hash: "wrong-hash" },
  { message_id: "wrong-assistant" },
  { target_conversation_id: "other" },
  { status: "completed" },
])("does not dispatch a mismatched claim receipt: %j", async (change) => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  vi.mocked(api.post).mockResolvedValueOnce({
    ...accepted,
    status: "processing",
    ...change,
  });
  await consumeLocalDeliveries("account");
  expect(sendTurn).not.toHaveBeenCalled();
  expect(useConversationStore.getState().byId).toEqual({});
});

it("coalesces overlapping inbox reads without double claiming the request", async () => {
  const { consumeLocalDeliveries } = await consumer();
  await Promise.all([
    consumeLocalDeliveries("account"),
    consumeLocalDeliveries("account"),
  ]);
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("queues behind the target's live turn without taking its primary stream or changing its assistant", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  setActiveSidecarTurn("side", "owned-root", "target", "live-turn");
  useConversationStore.getState().addMessage(
    {
      id: "live-assistant",
      role: "assistant",
      content: "还在运行",
      createdAt: "2026-12-07T00:00:00Z",
      isStreaming: true,
      executionId: null,
    },
    "side",
  );
  const before = getRuntime("side").messages[0];
  const deliverMessage = vi.fn(async () => ({
    status: "queued",
    queueId: "existing-fifo",
    position: 1,
    queueDepth: 1,
  }));
  vi.stubGlobal("window", { sidecarApi: { deliverMessage } });
  try {
    await consumeLocalDeliveries("account");
    expect(sendTurn).not.toHaveBeenCalled();
    expect(deliverMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "side",
        delivery: "queue",
        rootId: "owned-root",
        subpath: "target",
        userMessageId: "fixed-user",
        messageId: "fixed-assistant",
        traceId: "a".repeat(32),
      }),
    );
    expect(
      getRuntime("side").messages.find((m) => m.id === "live-assistant"),
    ).toEqual(before);
    expect(useQueuedTurnsStore.getState().list("side")).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("consumes on shell start and fulfill reconnect, and stops after unmount", async () => {
  const module = await consumer();
  expect(module).toHaveProperty(
    "startLocalDeliveryConsumer",
    expect.any(Function),
  );
  const { onFulfillFrame } = await import("@/services/fulfillStream");
  vi.mocked(api.get).mockResolvedValue([]);
  const stop = module.startLocalDeliveryConsumer("account");
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
  const listener = vi.mocked(onFulfillFrame).mock.calls[0][0];
  listener({ type: "ready" });
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  listener({ type: "conversation_delivery_pending" });
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
  stop();
  listener({ type: "ready" });
  await Promise.resolve();
  expect(api.get).toHaveBeenCalledTimes(3);
});

it("does not let one running target block dispatch to another conversation", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  const second = {
    ...accepted,
    request_id: "request-2",
    target_conversation_id: "side-2",
    user_message_id: "fixed-user-2",
    message_id: "fixed-assistant-2",
  };
  queryClient.setQueryData(conversationKeys.grouped, {
    folders: [],
    conversations: [{ id: "side" }, { id: "side-2" }],
  });
  vi.mocked(api.get)
    .mockResolvedValueOnce([accepted, second])
    .mockResolvedValue([]);
  vi.mocked(api.post).mockImplementation(async (url) => ({
    ...(String(url).includes("request-2") ? second : accepted),
    status: "processing",
  }));
  let release: (value: { unstartedRefusal: boolean }) => void = () => {};
  vi.mocked(sendTurn).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = consumeLocalDeliveries("account");
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(getRuntime("side-2").messages[0].id).toBe("fixed-user-2");
  } finally {
    release({ unstartedRefusal: false });
    await pending;
  }
});

it("re-reads accepted work after a same-account shell remount during the previous read", async () => {
  const module = await consumer();
  let release: (value: unknown[]) => void = () => {};
  vi.mocked(api.get).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  vi.mocked(api.get).mockResolvedValue([]);
  const stopFirst = module.startLocalDeliveryConsumer("account");
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
  stopFirst();
  const stopSecond = module.startLocalDeliveryConsumer("account");
  try {
    release([accepted]);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  } finally {
    stopSecond();
  }
});

it("leaves a preflight-busy target accepted until its existing primary stream releases", async () => {
  const module = await consumer();
  const { claimPrimaryStream, releasePrimaryStream } = await import(
    "@/services/turns/streamOwnership"
  );
  const token = claimPrimaryStream("side");
  vi.mocked(api.get).mockResolvedValueOnce([accepted]).mockResolvedValue([]);
  const stop = module.startLocalDeliveryConsumer("account");
  try {
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    expect(api.post).not.toHaveBeenCalled();
    releasePrimaryStream("side", token);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  } finally {
    releasePrimaryStream("side", token);
    stop();
  }
});

it("does not take a primary stream opened while the durable claim receipt was in flight", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  const { claimPrimaryStream, releasePrimaryStream } = await import(
    "@/services/turns/streamOwnership"
  );
  let release: (value: unknown) => void = () => {};
  vi.mocked(api.post).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = consumeLocalDeliveries("account");
  await vi.waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  const token = claimPrimaryStream("side");
  try {
    release({ ...accepted, status: "processing" });
    await pending;
    expect(sendTurn).not.toHaveBeenCalled();
    expect(useConversationStore.getState().byId).toEqual({});
  } finally {
    releasePrimaryStream("side", token);
  }
});

it("does not cache or dispatch a cold metadata response from the previous account", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { listGrouped } = await import("@/services/conversations");
  queryClient.clear();
  let release: (value: { folders: []; conversations: [] }) => void = () => {};
  vi.mocked(listGrouped).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = consumeLocalDeliveries("account");
  await vi.waitFor(() => expect(listGrouped).toHaveBeenCalledTimes(1));
  signIn("other");
  release({ folders: [], conversations: [] });
  await pending;
  expect(queryClient.getQueryData(conversationKeys.grouped)).toBeUndefined();
  expect(api.post).not.toHaveBeenCalled();
});

it("reads beyond a full inbox page without a skipped target starving later accepted work", async () => {
  const { consumeLocalDeliveries } = await consumer();
  const { sendTurn } = await import("@/services/turns/stream");
  const fullPage = Array.from({ length: 100 }, (_, index) => ({
    ...accepted,
    request_id: `skip-${index}`,
    target_device_id: "other-device",
  }));
  vi.mocked(api.get)
    .mockResolvedValueOnce(fullPage)
    .mockResolvedValueOnce([accepted])
    .mockResolvedValue([]);
  await consumeLocalDeliveries("account");
  expect(api.get).toHaveBeenNthCalledWith(
    2,
    "/v1/conversations/deliveries/pending?after=skip-99",
  );
  expect(sendTurn).toHaveBeenCalledTimes(1);
});

it("does not dispatch after shell cleanup while a claim is in flight", async () => {
  const module = await consumer();
  expect(module).toHaveProperty(
    "startLocalDeliveryConsumer",
    expect.any(Function),
  );
  const { sendTurn } = await import("@/services/turns/stream");
  let release: (value: unknown) => void = () => {};
  vi.mocked(api.post).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const stop = module.startLocalDeliveryConsumer("account");
  await vi.waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  stop();
  release({ ...accepted, status: "processing" });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  expect(sendTurn).not.toHaveBeenCalled();
  expect(useConversationStore.getState().byId).toEqual({});
});
