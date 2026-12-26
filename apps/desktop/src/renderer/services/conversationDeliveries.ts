import { conversationUiGet, conversationUiSet } from "@/lib/uiStorage";
import { useAuthStore } from "@/stores/auth";
import { ApiError, api } from "./api";

export interface DeliveryTarget {
  id: string;
  title: string;
  updated_at: string;
}

export interface DeliveryReceipt {
  source_conversation_id: string;
  target_conversation_id: string;
  target_title: string;
  source_message_ids: string[];
  summary: string | null;
  content: string;
  payload_hash: string;
  engine: "cloud" | "sidecar";
  local_root_id: string | null;
  local_subpath: string | null;
  target_device_id: string | null;
  request_id: string;
  status:
    | "accepted"
    | "queued"
    | "processing"
    | "completed"
    | "failed"
    | "needs-confirmation";
  user_message_id: string;
  message_id: string;
  trace_id: string;
  detail?: string | null;
}

const sending = new Map<string, Promise<DeliveryReceipt>>();
function requireAccount(accountId: string): void {
  const auth = useAuthStore.getState();
  if (
    auth.status !== "authenticated" ||
    auth.user?.id !== accountId ||
    !auth.sessionVerified
  )
    throw new Error("账号已改变，请重新选择发送目标");
}

/** Same-workspace main conversations that accept an explicit send. */
export function listDeliveryTargets(
  sourceId: string,
): Promise<DeliveryTarget[]> {
  return api.get(`/v1/conversations/${sourceId}/delivery-targets`);
}

export function readDelivery(
  sourceId: string,
  requestId: string,
): Promise<DeliveryReceipt> {
  return api.get(`/v1/conversations/${sourceId}/deliveries/${requestId}`);
}

/**
 * One-call send: the backend owns content, admission and the receipt.
 * The client only picks the target conversation; the stored request id keeps a
 * retried call idempotent and is queried before any repost.
 */
export function sendDelivery(
  accountId: string,
  sourceId: string,
  targetId: string,
  messageIds: string[],
): Promise<DeliveryReceipt> {
  try {
    requireAccount(accountId);
  } catch (error) {
    return Promise.reject(error);
  }
  const key = JSON.stringify([accountId, sourceId, targetId, messageIds]);
  const existing = sending.get(key);
  if (existing) return existing;
  const leaf = `delivery-send:${encodeURIComponent(key)}`;
  const stored = conversationUiGet<unknown>(sourceId, leaf);
  const retrying = typeof stored === "string" && stored.length > 0;
  const requestId = retrying ? stored : crypto.randomUUID();
  conversationUiSet(sourceId, leaf, requestId);
  const request = (async () => {
    let result: DeliveryReceipt | null = null;
    if (retrying) {
      try {
        result = await readDelivery(sourceId, requestId);
      } catch (error) {
        // Network/auth/5xx does not prove that the old request was not accepted.
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
    }
    if (result === null) {
      requireAccount(accountId);
      result = await api.post<DeliveryReceipt>(
        `/v1/conversations/${sourceId}/deliveries/send`,
        {
          request_id: requestId,
          target_conversation_id: targetId,
          source_message_ids: messageIds,
        },
      );
    }
    requireAccount(accountId);
    if (
      result.request_id !== requestId ||
      result.source_conversation_id !== sourceId ||
      result.target_conversation_id !== targetId
    )
      throw new Error("投递回执与来源或目标不符");
    if (result.status === "failed") conversationUiSet(sourceId, leaf, "");
    return result;
  })().finally(() => {
    if (sending.get(key) === request) sending.delete(key);
  });
  sending.set(key, request);
  return request;
}
