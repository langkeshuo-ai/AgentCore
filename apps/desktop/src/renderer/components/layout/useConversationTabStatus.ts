import { useConversationAwaitingAttention } from "@/stores/aiAttention";
import {
  conversationSidebarActivityStatus,
  useAiTurnActivityStore,
  useConversationCloudRunning,
  useConversationGraphLive,
} from "@/stores/aiTurnActivity";
import {
  useConversationGenerating,
  useConversationStore,
} from "@/stores/conversation";
import {
  isAwaitingUserEntry,
  isColdResumeKind,
  useInteractionStore,
} from "@/stores/interactions";
import { usePausedTurnStore } from "@/stores/pausedTurns";
import { useEffect, useRef, useState } from "react";

export type ConversationTabStatus =
  | "idle"
  | "running"
  | "awaiting"
  | "completed"
  | "failed";

const COMPLETED_VISIBLE_MS = 3000;

/**
 * 标签状态点：等你 > 运行中 > 失败 > 刚完成（3s）> 空闲。
 * 运行/等你复用侧栏同一套判定，避免两处灯不一致。
 */
export function useConversationTabStatus(
  conversationId: string,
  localContainerRootId?: string | null,
): ConversationTabStatus {
  const isGenerating = useConversationGenerating(conversationId);
  const cloudRunning = useConversationCloudRunning(conversationId);
  const graphLive = useConversationGraphLive(conversationId);
  const awaitingInteraction = useInteractionStore((s) =>
    [...s.byId.values()].some(
      (entry) =>
        entry.conversationId === conversationId && isAwaitingUserEntry(entry),
    ),
  );
  const awaitingResume = usePausedTurnStore((s) =>
    s.pending.some(
      (entry) =>
        entry.conversationId === conversationId && isColdResumeKind(entry.kind),
    ),
  );
  const awaitingAttention = useConversationAwaitingAttention(conversationId);
  const executionVia = useConversationStore(
    (s) => s.byId[conversationId]?.executionVia ?? null,
  );
  const lastAssistant = useConversationStore((s) => {
    const messages = s.byId[conversationId]?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant") return messages[i];
    }
    return null;
  });
  const lastDone = useAiTurnActivityStore((s) => s.lastDone);

  const activity = conversationSidebarActivityStatus({
    awaiting: awaitingInteraction || awaitingResume || awaitingAttention,
    cloudRunning,
    isGenerating,
    executionVia,
    localContainerRootId,
    graphLive,
  });
  const failed = Boolean(
    !isGenerating &&
      lastAssistant &&
      (lastAssistant.outcome === "error" ||
        lastAssistant.status === "failed" ||
        Boolean(lastAssistant.error)),
  );

  const [completed, setCompleted] = useState(false);
  const prevGenerating = useRef(isGenerating);
  useEffect(() => {
    const wasGenerating = prevGenerating.current;
    prevGenerating.current = isGenerating;
    if (!wasGenerating || isGenerating || failed) return;
    setCompleted(true);
    const timer = setTimeout(() => setCompleted(false), COMPLETED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [isGenerating, failed]);

  useEffect(() => {
    if (
      !lastDone ||
      lastDone.conversationId !== conversationId ||
      lastDone.reason !== "completed"
    ) {
      return;
    }
    setCompleted(true);
    const timer = setTimeout(() => setCompleted(false), COMPLETED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [conversationId, lastDone]);

  if (activity === "awaiting") return "awaiting";
  if (activity === "running") return "running";
  if (failed) return "failed";
  if (completed) return "completed";
  return "idle";
}
