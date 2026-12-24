import { useChatPaneScope } from "@/lib/chatPaneContext";
import { useSidePanelStore } from "@/stores/sidePanel";
import { useCallback } from "react";

/** Capture the hosting pane at the actual click entry; explicit null never borrows page focus. */
export function useRunDetailOpener() {
  const conversationId = useChatPaneScope();
  const showRunDetail = useSidePanelStore((s) => s.showRunDetail);
  return useCallback(
    (messageId: string, runId: string, title?: string) =>
      conversationId === undefined
        ? showRunDetail(messageId, runId, title)
        : showRunDetail(messageId, runId, title, conversationId),
    [conversationId, showRunDetail],
  );
}
