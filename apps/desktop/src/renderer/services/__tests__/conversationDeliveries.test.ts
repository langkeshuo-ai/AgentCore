// @vitest-environment jsdom
import { queryClient } from "@/lib/queryClient";
import { ApiError, api } from "@/services/api";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/services/api", async (original) => {
  const actual = await original<typeof import("@/services/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});
vi.mock("@/services/deviceIdentity", () => ({
  getDeviceId: vi.fn(async () => "device-a"),
}));

const receipt = {
  source_conversation_id: "main",
  target_conversation_id: "peer",
  target_title: "同工作区目标",
  source_message_ids: ["chosen"],
  summary: null,
  content: "服务端组装的内容",
  payload_hash: "hash-a",
  engine: "cloud" as const,
  local_root_id: null,
  local_subpath: null,
  target_device_id: null,
  request_id: "request-a",
  status: "queued",
  user_message_id: "user-a",
  message_id: "assistant-a",
  trace_id: "trace-a",
};

type PostBody = {
  request_id: string;
  target_conversation_id: string;
  source_message_ids: string[];
};

/** The backend echoes the client request id and the chosen target in its receipt. */
function echoPost(overrides: Record<string, unknown> = {}) {
  vi.mocked(api.post).mockImplementation(async (_path, body) => ({
    ...receipt,
    request_id: (body as PostBody).request_id,
    target_conversation_id: (body as PostBody).target_conversation_id,
    ...overrides,
  }));
}
function posted(index: number): PostBody {
  return vi.mocked(api.post).mock.calls[index]?.[1] as PostBody;
}

async function service() {
  const module = await import("../conversationDeliveries").catch(() => ({}));
  expect(module).toHaveProperty("sendDelivery", expect.any(Function));
  return module as typeof import("../conversationDeliveries");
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
  vi.clearAllMocks();
  queryClient.clear();
  localStorage.clear();
  signIn("a");
  useConversationStore.setState({
    currentConversationId: "different-focus",
    byId: {},
  });
});

it("lists send targets from the backend for the source conversation", async () => {
  const delivery = await service();
  const targets = [
    { id: "peer", title: "同工作区目标", updated_at: "2026-12-21T00:00:00Z" },
  ];
  vi.mocked(api.get).mockResolvedValueOnce(targets);
  await expect(delivery.listDeliveryTargets("main")).resolves.toEqual(targets);
  expect(api.get).toHaveBeenCalledWith(
    "/v1/conversations/main/delivery-targets",
  );
});

it("sends the chosen conversation in one call without drafting or dispatching locally", async () => {
  const delivery = await service();
  echoPost();
  const result = await delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  expect(result.request_id).toBe(posted(0).request_id);
  expect(api.post).toHaveBeenCalledWith(
    "/v1/conversations/main/deliveries/send",
    {
      request_id: expect.any(String),
      target_conversation_id: "peer",
      source_message_ids: ["chosen"],
    },
  );
  expect(useConversationStore.getState().byId).toEqual({});
});

it("queries a durable intent before retrying a lost receipt and never reposts an accepted request", async () => {
  const delivery = await service();
  vi.mocked(api.post).mockRejectedValueOnce(new Error("receipt lost"));
  await expect(
    delivery.sendDelivery("a", "main", "peer", ["chosen"]),
  ).rejects.toThrow("receipt lost");
  const submitted = posted(0);
  expect(submitted.request_id).toEqual(expect.any(String));
  vi.mocked(api.get).mockResolvedValueOnce({
    ...receipt,
    request_id: submitted.request_id,
  });
  const outcome = await delivery
    .sendDelivery("a", "main", "peer", ["chosen"])
    .then(
      (value) => ({ receipt: value }),
      (error: unknown) => ({ error }),
    );
  expect(outcome).toEqual({
    receipt: { ...receipt, request_id: submitted.request_id },
  });
  expect(api.get).toHaveBeenLastCalledWith(
    `/v1/conversations/main/deliveries/${submitted.request_id}`,
  );
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(useConversationStore.getState().currentConversationId).toBe(
    "different-focus",
  );
  expect(useConversationStore.getState().byId).toEqual({});
});

it("coalesces double clicks into one request", async () => {
  const delivery = await service();
  let resolve!: (value: unknown) => void;
  vi.mocked(api.post).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const first = delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  const second = delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  expect(first).toBe(second);
  const requestId = posted(0).request_id;
  const expected = { ...receipt, request_id: requestId };
  resolve(expected);
  await expect(first).resolves.toEqual(expected);
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("rejects a receipt for a different durable request even when the payload matches", async () => {
  const delivery = await service();
  echoPost();
  await delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  vi.mocked(api.get).mockResolvedValueOnce({
    ...receipt,
    request_id: "other-request",
  });
  const outcome = await delivery
    .sendDelivery("a", "main", "peer", ["chosen"])
    .then(
      (value) => value,
      (error: unknown) => error,
    );
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome).toHaveProperty("message", expect.stringContaining("回执"));
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("does not blind post when querying the original request fails for a non-404 reason", async () => {
  const delivery = await service();
  vi.mocked(api.post).mockRejectedValueOnce(new Error("receipt lost"));
  await expect(
    delivery.sendDelivery("a", "main", "peer", ["chosen"]),
  ).rejects.toThrow("receipt lost");
  vi.mocked(api.get).mockRejectedValueOnce(new Error("offline"));
  await expect(
    delivery.sendDelivery("a", "main", "peer", ["chosen"]),
  ).rejects.toThrow("offline");
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("refuses a stale account before sending", async () => {
  const delivery = await service();
  signIn("b");
  await expect(
    delivery.sendDelivery("a", "main", "peer", ["chosen"]),
  ).rejects.toThrow();
  expect(api.get).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

it("clears a failed intent so the next click sends a fresh request", async () => {
  const delivery = await service();
  echoPost({ status: "failed" });
  await delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  const first = posted(0).request_id;
  echoPost();
  await delivery.sendDelivery("a", "main", "peer", ["chosen"]);
  const second = posted(1).request_id;
  expect(second).not.toBe(first);
  expect(api.get).not.toHaveBeenCalled();
});

it("reposts with the same request id after a 404 on the stored intent", async () => {
  const delivery = await service();
  vi.mocked(api.post).mockRejectedValueOnce(new Error("receipt lost"));
  await delivery
    .sendDelivery("a", "main", "peer", ["chosen"])
    .catch(() => undefined);
  const first = posted(0).request_id;
  vi.mocked(api.get).mockRejectedValueOnce(new ApiError(404, "missing"));
  echoPost();
  await expect(
    delivery.sendDelivery("a", "main", "peer", ["chosen"]),
  ).resolves.toMatchObject({ request_id: first });
  expect(api.post).toHaveBeenCalledTimes(2);
  expect(posted(1).request_id).toBe(first);
});
