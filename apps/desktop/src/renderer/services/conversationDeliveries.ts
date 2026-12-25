import { conversationUiGet, conversationUiSet } from "@/lib/uiStorage";
import { useAuthStore } from "@/stores/auth";
import { ApiError, api } from "./api";

export interface DeliveryPreview {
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
}
export interface DeliveryReceipt extends DeliveryPreview {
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
  target_device_id: string | null;
  detail?: string | null;
}

const confirming = new Map<string, Promise<DeliveryReceipt>>();
function requireAccount(accountId: string): void {
  const auth = useAuthStore.getState();
  if (
    auth.status !== "authenticated" ||
    auth.user?.id !== accountId ||
    !auth.sessionVerified
  )
    throw new Error("账号已改变，请重新预览投递目标");
}

export function previewDelivery(
  sourceId: string,
  targetId: string,
  messageIds: string[],
  summary: string | null,
): Promise<DeliveryPreview> {
  return api.post(`/v1/conversations/${sourceId}/deliveries/preview`, {
    target_conversation_id: targetId,
    source_message_ids: messageIds,
    summary,
  });
}

export function readDelivery(
  sourceId: string,
  requestId: string,
): Promise<DeliveryReceipt> {
  return api.get(`/v1/conversations/${sourceId}/deliveries/${requestId}`);
}

/** Durable *client intent*, not a server acceptance receipt. Query before every retry. */
export function confirmDelivery(
  accountId: string,
  preview: DeliveryPreview,
): Promise<DeliveryReceipt> {
  try {
    requireAccount(accountId);
  } catch (error) {
    return Promise.reject(error);
  }
  const source = preview.source_conversation_id;
  const key = JSON.stringify([
    accountId,
    source,
    preview.target_conversation_id,
    preview.payload_hash,
  ]);
  const existing = confirming.get(key);
  if (existing) return existing;
  const leaf = `delivery-intent:${encodeURIComponent(key)}`;
  const stored = conversationUiGet<unknown>(source, leaf);
  const requestId =
    typeof stored === "string" && stored ? stored : crypto.randomUUID();
  conversationUiSet(source, leaf, requestId);
  const request = (async () => {
    let result: DeliveryReceipt;
    try {
      result = await readDelivery(source, requestId);
    } catch (error) {
      // Network/auth/5xx does not prove that the old request was not accepted.
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      requireAccount(accountId);
      result = await api.post<DeliveryReceipt>(
        `/v1/conversations/${source}/deliveries`,
        {
          request_id: requestId,
          target_conversation_id: preview.target_conversation_id,
          source_message_ids: preview.source_message_ids,
          summary: preview.summary,
          preview_hash: preview.payload_hash,
          confirmed: true,
        },
      );
    }
    requireAccount(accountId);
    if (
      result.request_id !== requestId ||
      result.source_conversation_id !== source ||
      result.target_conversation_id !== preview.target_conversation_id ||
      result.payload_hash !== preview.payload_hash
    )
      throw new Error("投递回执与确认的来源、目标或内容不符");
    return result;
  })().finally(() => {
    if (confirming.get(key) === request) confirming.delete(key);
  });
  confirming.set(key, request);
  return request;
}
