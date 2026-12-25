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

const preview = {
  source_conversation_id: "main",
  target_conversation_id: "side",
  target_title: "旁聊准确目标",
  source_message_ids: ["chosen"],
  summary: null,
  content: "用户确认的来源资料",
  payload_hash: "hash-a",
  engine: "cloud" as const,
  local_root_id: null,
  local_subpath: null,
  target_device_id: null,
};
const receipt = {
  ...preview,
  request_id: "request-a",
  status: "queued",
  user_message_id: "user-a",
  message_id: "assistant-a",
  trace_id: "trace-a",
  target_device_id: null,
};

async function service() {
  const module = await import("../conversationDeliveries").catch(() => ({}));
  expect(module).toHaveProperty("confirmDelivery", expect.any(Function));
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

it("previews persisted selected messages without drafting or dispatching a turn", async () => {
  const delivery = await service();
  vi.mocked(api.post).mockResolvedValueOnce(preview);
  const result = await delivery.previewDelivery(
    "main",
    "side",
    ["chosen"],
    null,
  );
  expect(result).toEqual(preview);
  expect(api.post).toHaveBeenCalledWith(
    "/v1/conversations/main/deliveries/preview",
    {
      target_conversation_id: "side",
      source_message_ids: ["chosen"],
      summary: null,
    },
  );
  expect(useConversationStore.getState().byId).toEqual({});
});

it("queries a durable intent before retrying a lost receipt and never reposts an accepted request", async () => {
  const delivery = await service();
  vi.mocked(api.get).mockRejectedValueOnce(new ApiError(404, "missing"));
  vi.mocked(api.post).mockRejectedValueOnce(new Error("receipt lost"));
  await expect(delivery.confirmDelivery("a", preview)).rejects.toThrow(
    "receipt lost",
  );
  const submitted = vi.mocked(api.post).mock.calls[0]?.[1] as {
    request_id: string;
  };
  expect(submitted.request_id).toEqual(expect.any(String));
  vi.mocked(api.get).mockResolvedValueOnce({
    ...receipt,
    request_id: submitted.request_id,
  });
  const outcome = await delivery.confirmDelivery("a", preview).then(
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

it("coalesces double confirmation into one query and one accepted request", async () => {
  const delivery = await service();
  let resolve!: (value: unknown) => void;
  vi.mocked(api.get).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const first = delivery.confirmDelivery("a", preview);
  const second = delivery.confirmDelivery("a", preview);
  expect(first).toBe(second);
  const requestId = String(vi.mocked(api.get).mock.calls[0]?.[0])
    .split("/")
    .at(-1);
  const expected = { ...receipt, request_id: requestId };
  resolve(expected);
  await expect(first).resolves.toEqual(expected);
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(api.post).not.toHaveBeenCalled();
});

it("rejects a receipt for a different durable request even when the payload matches", async () => {
  const delivery = await service();
  vi.mocked(api.get).mockResolvedValueOnce(receipt);
  const outcome = await delivery.confirmDelivery("a", preview).then(
    (value) => value,
    (error: unknown) => error,
  );
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome).toHaveProperty("message", expect.stringContaining("回执"));
  expect(api.post).not.toHaveBeenCalled();
});

it("does not blind post when querying the original request fails for a non-404 reason", async () => {
  const delivery = await service();
  vi.mocked(api.get).mockRejectedValueOnce(new Error("offline"));
  await expect(delivery.confirmDelivery("a", preview)).rejects.toThrow(
    "offline",
  );
  expect(api.post).not.toHaveBeenCalled();
});

it("refuses a stale account before acceptance, even with a previously shown preview", async () => {
  const delivery = await service();
  signIn("b");
  await expect(delivery.confirmDelivery("a", preview)).rejects.toThrow();
  expect(api.get).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

it("keeps the confirmed hash, source and target in the accepted payload", async () => {
  const delivery = await service();
  vi.mocked(api.get).mockRejectedValueOnce(new ApiError(404, "missing"));
  vi.mocked(api.post).mockImplementationOnce(async (_path, body) => ({
    ...receipt,
    request_id: (body as { request_id: string }).request_id,
  }));
  await delivery.confirmDelivery("a", preview);
  expect(api.post).toHaveBeenCalledWith("/v1/conversations/main/deliveries", {
    request_id: expect.any(String),
    target_conversation_id: "side",
    source_message_ids: ["chosen"],
    summary: null,
    preview_hash: "hash-a",
    confirmed: true,
  });
});
