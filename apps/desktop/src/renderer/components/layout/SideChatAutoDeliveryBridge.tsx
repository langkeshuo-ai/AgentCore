/**
 * [INPUT]: Owner-scoped material revision; existing guarded message-window reader.
 * [OUTPUT]: Refreshes only visible idle panes after passive material commits.
 * [POS]: Explicit auto-delivery observer (agent task / legacy policy), not a sender.
 */
import { api } from "@/services/api";
import { loadLatestWindow } from "@/services/messages";
import { hasLocalConversationStream } from "@/services/turns/streamOwnership";
import { useAuthStore } from "@/stores/auth";
import { getRuntime } from "@/stores/conversation";
import { useEffect } from "react";

type Revision = { revision: string | null; user_message_id: string | null };

export function SideChatAutoDeliveryBridge({
  accountId,
  ownerId,
  activeSideId,
}: { accountId: string; ownerId: string; activeSideId: string | null }) {
  const identity = useAuthStore(
    (state) =>
      `${state.status}:${state.user?.id ?? ""}:${state.sessionVerified}`,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity is an intentional re-run key when auth state changes
  useEffect(() => {
    const ac = new AbortController();
    const current = () => {
      const auth = useAuthStore.getState();
      return (
        !ac.signal.aborted &&
        auth.status === "authenticated" &&
        auth.sessionVerified &&
        auth.user?.id === accountId
      );
    };
    const seen = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (!current()) return;
      // At most two visible targets. Never fan out over every related conversation.
      for (const target of new Set([
        ownerId,
        ...(activeSideId ? [activeSideId] : []),
      ])) {
        if (!current()) return;
        try {
          const revision = await api.get<Revision>(
            `/v1/conversations/${target}/automatic-material-revision`,
            { signal: ac.signal },
          );
          if (!current()) return;
          if (
            !revision?.revision ||
            !revision.user_message_id ||
            seen.get(target) === revision.revision
          )
            continue;
          const runtime = getRuntime(target);
          if (
            runtime.messages.some((row) => row.id === revision.user_message_id)
          ) {
            seen.set(target, revision.revision);
            continue;
          }
          if (runtime.isGenerating || hasLocalConversationStream(target))
            continue;
          if (
            await loadLatestWindow(target, {
              softRefresh: true,
              signal: ac.signal,
            })
          ) {
            seen.set(target, revision.revision);
          }
        } catch {
          // Revision is a read hint, never execution permission; reconnect next tick.
        }
      }
      if (current())
        timer = setTimeout(() => {
          void tick();
        }, 5000);
    };
    void tick();
    return () => {
      ac.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [accountId, ownerId, activeSideId, identity]);
  return null;
}
