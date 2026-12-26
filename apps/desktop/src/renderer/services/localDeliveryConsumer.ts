/** Accepted local deliveries reuse the normal dispatcher, never a cloud fallback. */
import type { GroupedConversations } from "@/hooks/useConversations";
import { queryClient } from "@/lib/queryClient";
import { conversationKeys } from "@/lib/queryKeys";
import { SIDE_CHAT_DELIVERY_ORIGIN } from "@/lib/sideChatMaterial";
import { notifyError } from "@/lib/toast";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import { useQueuedTurnsStore } from "@/stores/queuedTurns";
import { api } from "./api";
import type { DeliveryReceipt } from "./conversationDeliveries";
import { listGrouped } from "./conversations";
import { getDeviceId } from "./deviceIdentity";
import { onFulfillFrame } from "./fulfillStream";
import {
  getActiveSidecarTarget,
  getLastSidecarTarget,
  liveSidecarTarget,
  resolveNewTurnBind,
} from "./sidecarRouting";
import { sendMidFlightMessage } from "./turns/midFlight";
import { sendTurn } from "./turns/stream";
import {
  isPrimaryStreamIdle,
  onPrimaryStreamIdle,
} from "./turns/streamOwnership";

const consuming = new Map<
  string,
  { request: Promise<void>; active: () => boolean }
>();

/** Coalescing is transport hygiene; only the server's CAS grants execution. */
export function consumeLocalDeliveries(
  accountId: string,
  stillMounted: () => boolean = () => true,
  defer: (conversationId: string) => void = () => {},
): Promise<void> {
  const active = () => {
    const auth = useAuthStore.getState();
    return (
      stillMounted() &&
      auth.status === "authenticated" &&
      auth.sessionVerified &&
      auth.user?.id === accountId
    );
  };
  const existing = consuming.get(accountId);
  if (existing?.active()) return existing.request;
  const request = consumePending(active, defer).finally(() => {
    if (consuming.get(accountId)?.request === request)
      consuming.delete(accountId);
  });
  consuming.set(accountId, { request, active });
  return request;
}

async function consumePending(
  active: () => boolean,
  defer: (conversationId: string) => void,
): Promise<void> {
  if (!active()) return;
  const deviceId = await getDeviceId();
  let after: string | null = null;
  while (active()) {
    const pending: DeliveryReceipt[] = await api.get<DeliveryReceipt[]>(
      `/v1/conversations/deliveries/pending${after ? `?after=${encodeURIComponent(after)}` : ""}`,
    );
    if (!active()) return;
    for (const row of pending) {
      if (!active()) return;
      if (
        row.engine !== "sidecar" ||
        row.status !== "accepted" ||
        row.target_device_id !== deviceId ||
        !row.local_root_id ||
        row.local_subpath == null
      )
        continue;
      let grouped = queryClient.getQueryData<GroupedConversations>(
        conversationKeys.grouped,
      );
      if (
        !grouped?.conversations.some(
          (conv) => conv.id === row.target_conversation_id,
        )
      ) {
        grouped = await listGrouped();
        if (!active()) return;
        queryClient.setQueryData(conversationKeys.grouped, grouped);
      }
      if (
        !grouped?.conversations.some(
          (conv) => conv.id === row.target_conversation_id,
        )
      )
        continue;
      const target = liveSidecarTarget(
        await resolveNewTurnBind(row.target_conversation_id),
      );
      if (!active()) return;
      if (
        !target ||
        target.rootId !== row.local_root_id ||
        target.subpath !== row.local_subpath
      )
        continue;
      if (
        !isPrimaryStreamIdle(row.target_conversation_id) &&
        !getActiveSidecarTarget(row.target_conversation_id)
      ) {
        defer(row.target_conversation_id);
        continue;
      }
      try {
        const claimed = await api.post<DeliveryReceipt>(
          `/v1/conversations/${row.source_conversation_id}/deliveries/${row.request_id}/claim`,
          {
            payload_hash: row.payload_hash,
            local_root_id: target.rootId,
            local_subpath: target.subpath,
          },
        );
        if (
          claimed.status !== "processing" ||
          (
            [
              "request_id",
              "source_conversation_id",
              "target_conversation_id",
              "payload_hash",
              "content",
              "user_message_id",
              "message_id",
              "trace_id",
              "local_root_id",
              "local_subpath",
              "target_device_id",
              "engine",
            ] as const
          ).some((key) => claimed[key] !== row[key])
        )
          continue;
      } catch {
        // A lost commit receipt is not permission to retry or execute.
        continue;
      }
      if (!active()) return;
      const live =
        getActiveSidecarTarget(row.target_conversation_id) ??
        (useQueuedTurnsStore.getState().list(row.target_conversation_id)
          .length > 0
          ? getLastSidecarTarget(row.target_conversation_id)
          : null);
      if (live) {
        if (live.rootId !== target.rootId || live.subpath !== target.subpath)
          continue;
        await sendMidFlightMessage(
          row.target_conversation_id,
          row.content,
          undefined,
          "queue",
          undefined,
          {
            sidecarTarget: target,
            userMessageId: row.user_message_id,
            messageId: row.message_id,
            traceId: row.trace_id,
          },
        );
        continue;
      }
      // A normal primary can open while claim awaits its receipt. Never take it
      // over; this claimed request is reconciled from durable facts, not replayed.
      if (!isPrimaryStreamIdle(row.target_conversation_id)) continue;
      useConversationStore.getState().addMessage(
        {
          id: row.user_message_id,
          role: "user",
          content: row.content,
          createdAt: new Date().toISOString(),
          executionId: null,
          isStreaming: false,
          origin: SIDE_CHAT_DELIVERY_ORIGIN,
        },
        row.target_conversation_id,
      );
      // sendTurn synchronously owns its primary preflight, then pumps in the
      // background. Another conversation must not wait for this model to finish.
      void sendTurn({
        conversationId: row.target_conversation_id,
        content: row.content,
        attachments: [],
        optimisticUserId: row.user_message_id,
        delivery: "queue",
        acceptedLocalTurn: {
          ...target,
          messageId: row.message_id,
          traceId: row.trace_id,
        },
      }).catch((error) => {
        if (active())
          notifyError(error, "投递发送异常，请核对目标历史；不会自动重投");
      });
      // Only persisted Message/journal/lease facts can establish terminal status.
    }
    if (pending.length < 100) return;
    const next = pending[pending.length - 1]?.request_id;
    if (!next || next === after) return;
    after = next;
  }
}

/** Shell lifetime, sharing the existing fulfill stream; no polling or second socket. */
export function startLocalDeliveryConsumer(accountId: string): () => void {
  let mounted = true;
  let draining = false;
  let requested = false;
  const deferred = new Map<string, () => void>();
  const defer = (conversationId: string) => {
    if (!mounted || deferred.has(conversationId)) return;
    const unsubscribe = onPrimaryStreamIdle(conversationId, () => {
      deferred.delete(conversationId);
      void wake();
    });
    deferred.set(conversationId, unsubscribe);
  };
  const wake = async () => {
    if (!mounted) return;
    requested = true;
    if (draining) return;
    draining = true;
    try {
      while (mounted && requested) {
        requested = false;
        await consumeLocalDeliveries(accountId, () => mounted, defer);
      }
    } catch {
      // Offline is durable accepted, not a failed model turn. Reconnect re-reads it.
    } finally {
      draining = false;
    }
  };
  const unsubscribe = onFulfillFrame((frame) => {
    if (
      frame.type === "ready" ||
      frame.type === "conversation_delivery_pending"
    )
      void wake();
  });
  void wake();
  return () => {
    mounted = false;
    unsubscribe();
    for (const release of deferred.values()) release();
    deferred.clear();
  };
}
