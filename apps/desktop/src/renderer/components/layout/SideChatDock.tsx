import { ChatView } from "@/components/chat/ChatView";
import { ConversationHydrateOverlay } from "@/components/chat/ConversationHydrateOverlay";
import { useBesideHydrate } from "@/components/chat/ConversationSplitView";
import { Button } from "@/components/ui";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  patchConversationCache,
  useGroupedConversations,
} from "@/hooks/useConversations";
import { ChatPaneProvider } from "@/lib/chatPane";
import { notifyError } from "@/lib/toast";
import { saveSideChatToSidebar } from "@/services/conversations";
import {
  createSideChat,
  openSideChatView,
  restoreSideChatViews,
} from "@/services/sideChats";
import { retainConversationFollow } from "@/services/turns/conversationFollow";
import { useAuthStore } from "@/stores/auth";
import type { Conversation } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** A normal chat observer, not another execution runtime or native float owner. */
function SideChatPane({
  side,
  accountId,
  active,
}: { side: Conversation; accountId: string; active: boolean }) {
  const hydrate = useBesideHydrate(side.id, true);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => retainConversationFollow(side.id), [side.id]);
  const save = async () => {
    if (saving.current || !useAuthStore.getState().sessionVerified) return;
    saving.current = true;
    setBusy(true);
    try {
      const saved = await saveSideChatToSidebar(side.id);
      if (
        saved.id !== side.id ||
        saved.sideChatOwnerId !== side.sideChatOwnerId ||
        saved.sideChatSaved !== true
      )
        throw new Error("保存回执的旁聊身份不符");
      if (useAuthStore.getState().user?.id === accountId) {
        // Summary write responses do not count history; keep the target's loaded config/counts.
        patchConversationCache(side.id, { sideChatSaved: true });
      }
    } catch (error) {
      notifyError(error instanceof Error ? error.message : "保存旁聊失败");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <ChatPaneProvider id={side.id}>
      <section
        aria-label={`旁聊：${side.title}`}
        className={`absolute inset-0 flex min-h-0 flex-col ${active ? "" : "hidden"}`}
      >
        <div className="flex h-10 shrink-0 items-center justify-end border-b border-border px-2">
          <Button
            variant="ghost"
            disabled={busy || side.sideChatSaved === true}
            onClick={() => void save()}
          >
            {side.sideChatSaved
              ? "已保存到左侧"
              : busy
                ? "保存中…"
                : "保存到左侧"}
          </Button>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <ChatView layout="split" ownsFind={false} />
          <ConversationHydrateOverlay
            phase={hydrate.phase}
            onRetry={hydrate.retry}
          />
        </div>
      </section>
    </ChatPaneProvider>
  );
}

/** Only mounted for an authenticated, persisted host; metadata remains query-owned. */
export function SideChatDock({
  accountId,
  ownerId,
}: { accountId: string; ownerId: string }) {
  const { data } = useGroupedConversations();
  const tabs = useSidePanelStore((state) => state.tabs);
  const activeId = useSidePanelStore((state) => state.activeTabId);
  useEffect(() => {
    if (!data) return;
    restoreSideChatViews(accountId, ownerId);
    for (const tab of tabs) {
      if (
        tab.kind !== "side-chat" ||
        tab.accountId !== accountId ||
        tab.ownerConversationId !== ownerId
      )
        continue;
      const side = data.conversations.find(
        (row) =>
          row.id === tab.conversationId && row.sideChatOwnerId === ownerId,
      );
      if (!side) useSidePanelStore.getState().closeTab(tab.id);
      else if (tab.title !== side.title)
        openSideChatView(accountId, ownerId, side, {
          activate: false,
          reveal: false,
        });
    }
  }, [accountId, ownerId, data, tabs]);
  return tabs.map((tab) => {
    if (
      tab.kind !== "side-chat" ||
      tab.accountId !== accountId ||
      tab.ownerConversationId !== ownerId
    )
      return null;
    const side = data?.conversations.find(
      (row) => row.id === tab.conversationId && row.sideChatOwnerId === ownerId,
    );
    return side ? (
      <SideChatPane
        key={tab.id}
        side={side}
        accountId={accountId}
        active={tab.id === activeId}
      />
    ) : null;
  });
}

export function SideChatMenuItems({
  accountId,
  ownerId,
}: { accountId: string; ownerId: string }) {
  const { data } = useGroupedConversations();
  const verified = useAuthStore((state) => state.sessionVerified);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <DropdownMenuItem
        disabled={busy || !verified}
        onSelect={() => {
          setBusy(true);
          void createSideChat(accountId, ownerId)
            .catch((error: unknown) => {
              notifyError(
                error instanceof Error ? error.message : "创建旁聊失败",
              );
            })
            .finally(() => setBusy(false));
        }}
      >
        <MessageSquare size={14} />
        新建旁聊
      </DropdownMenuItem>
      {data?.conversations
        .filter((row) => row.sideChatOwnerId === ownerId)
        .map((side) => (
          <DropdownMenuItem
            key={side.id}
            onSelect={() => openSideChatView(accountId, ownerId, side)}
          >
            <MessageSquare size={14} />
            打开旁聊：{side.title}
          </DropdownMenuItem>
        ))}
    </>
  );
}
