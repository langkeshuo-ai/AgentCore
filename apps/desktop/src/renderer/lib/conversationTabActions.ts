import { notifyInfo } from "@/lib/toast";
import { draftKeyFor, useComposerDraftStore } from "@/stores/composer";
import {
  type ConversationTab,
  conversationTabPath,
  useConversationTabsStore,
} from "@/stores/conversationTabs";
import type { NavigateFunction } from "react-router-dom";

function tabHasDraft(tab: ConversationTab): boolean {
  const key = draftKeyFor(tab.conversationId);
  const draft = useComposerDraftStore.getState().drafts[key];
  if (!draft) return false;
  return Boolean(
    draft.value ||
      draft.attachments.length > 0 ||
      draft.agentMentions.length > 0,
  );
}

export function navigateToConversationTab(
  tab: ConversationTab,
  navigate: NavigateFunction,
): void {
  navigate(conversationTabPath(tab));
}

export function closeConversationTab(
  tabId: string,
  navigate: NavigateFunction,
): void {
  const store = useConversationTabsStore.getState();
  const result = store.closeTab(tabId);
  if (!result) return;
  const { closed, nextActiveId, wasActive } = result;
  if (wasActive) {
    const next = nextActiveId
      ? useConversationTabsStore
          .getState()
          .tabs.find((tab) => tab.id === nextActiveId)
      : null;
    navigate(next ? conversationTabPath(next) : "/");
  }
  const hadDraft = tabHasDraft(closed);
  notifyInfo(`已关闭标签「${closed.title}」`, {
    description: hadDraft ? "未发送草稿已保留，可撤销恢复" : undefined,
    duration: 5000,
    action: {
      label: hadDraft ? "撤销并保留草稿" : "撤销",
      onClick: () => {
        const restored = useConversationTabsStore.getState().restoreClosed();
        if (restored) navigate(conversationTabPath(restored));
      },
    },
  });
}

export function closeActiveConversationTab(
  navigate: NavigateFunction,
): boolean {
  const active = useConversationTabsStore.getState().activeTabId;
  if (!active) return false;
  closeConversationTab(active, navigate);
  return true;
}

export function restoreClosedConversationTab(
  navigate: NavigateFunction,
): boolean {
  const restored = useConversationTabsStore.getState().restoreClosed();
  if (!restored) return false;
  navigate(conversationTabPath(restored));
  return true;
}
