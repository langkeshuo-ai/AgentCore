import { ChatView } from "@/components/chat/ChatView";
import { ConversationHydrateOverlay } from "@/components/chat/ConversationHydrateOverlay";
import { useBesideHydrate } from "@/components/chat/ConversationSplitView";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useGroupedConversations } from "@/hooks/useConversations";
import { ChatPaneProvider } from "@/lib/chatPane";
import { notifyError } from "@/lib/toast";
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
import { Fragment, useEffect, useState } from "react";
import { SideChatAutoDeliveryBridge } from "./SideChatAutoDeliveryBridge";
import { SideChatAutoDeliveryControls } from "./SideChatAutoDeliveryControls";

/** A normal chat observer, not another execution runtime or native float owner. */
function SideChatPane({
  side,
  active,
}: { side: Conversation; active: boolean }) {
  const hydrate = useBesideHydrate(side.id, true);
  useEffect(() => retainConversationFollow(side.id), [side.id]);
  return (
    <ChatPaneProvider id={side.id}>
      <section
        aria-label={`旁聊：${side.title}`}
        className={`absolute inset-0 flex min-h-0 flex-col ${active ? "" : "hidden"}`}
      >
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
  const activeSide = tabs.find(
    (tab) =>
      tab.id === activeId &&
      tab.kind === "side-chat" &&
      tab.accountId === accountId &&
      tab.ownerConversationId === ownerId,
  );
  const activeSideId =
    activeSide?.kind === "side-chat" &&
    data?.conversations.some(
      (row) =>
        row.id === activeSide.conversationId && row.sideChatOwnerId === ownerId,
    )
      ? activeSide.conversationId
      : null;
  return (
    <>
      {data?.conversations.some((row) => row.sideChatOwnerId === ownerId) && (
        <SideChatAutoDeliveryBridge
          accountId={accountId}
          ownerId={ownerId}
          activeSideId={activeSideId}
        />
      )}
      {tabs.map((tab) => {
        if (
          tab.kind !== "side-chat" ||
          tab.accountId !== accountId ||
          tab.ownerConversationId !== ownerId
        )
          return null;
        const side = data?.conversations.find(
          (row) =>
            row.id === tab.conversationId && row.sideChatOwnerId === ownerId,
        );
        return side ? (
          <SideChatPane key={tab.id} side={side} active={tab.id === activeId} />
        ) : null;
      })}
    </>
  );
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
          <Fragment key={side.id}>
            <DropdownMenuItem
              onSelect={() => openSideChatView(accountId, ownerId, side)}
            >
              <MessageSquare size={14} />
              打开旁聊：{side.title}
            </DropdownMenuItem>
            <SideChatAutoDeliveryControls
              accountId={accountId}
              conversationId={side.id}
            />
          </Fragment>
        ))}
    </>
  );
}
