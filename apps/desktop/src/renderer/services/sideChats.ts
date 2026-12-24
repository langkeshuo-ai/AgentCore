import {
  getConversations,
  upsertConversationFront,
} from "@/hooks/useConversations";
import { readSideChatViews } from "@/lib/sideChatViews";
import {
  conversationUiGet,
  conversationUiRemove,
  conversationUiSet,
} from "@/lib/uiStorage";
import { useAuthStore } from "@/stores/auth";
import { type Conversation, useConversationStore } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { createEmptyConversation } from "./conversations";

const creating = new Map<string, Promise<Conversation>>();

function isCurrentAccount(accountId: string): boolean {
  const auth = useAuthStore.getState();
  return auth.status === "authenticated" && auth.user?.id === accountId;
}

/** References are resolved from current server metadata, never from a stored title. */
export function openSideChatView(
  accountId: string,
  ownerId: string,
  side: Conversation,
  opts?: { activate?: boolean; reveal?: boolean },
): void {
  if (
    !isCurrentAccount(accountId) ||
    useConversationStore.getState().currentConversationId !== ownerId
  )
    return;
  const known = getConversations().find((row) => row.id === side.id);
  if (!known || known.sideChatOwnerId !== ownerId || known.id === ownerId)
    return;
  useSidePanelStore.getState().openTab(
    {
      kind: "side-chat",
      id: `side-chat:${encodeURIComponent(accountId)}:${known.id}`,
      title: known.title ?? "旁聊",
      accountId,
      ownerConversationId: ownerId,
      conversationId: known.id,
    },
    opts,
  );
}

export function restoreSideChatViews(accountId: string, ownerId: string): void {
  if (
    !isCurrentAccount(accountId) ||
    useConversationStore.getState().currentConversationId !== ownerId
  )
    return;
  const ids = readSideChatViews(accountId, ownerId);
  for (const id of ids) {
    const side = getConversations().find((row) => row.id === id);
    if (
      side &&
      !useSidePanelStore
        .getState()
        .tabs.some(
          (tab) =>
            tab.kind === "side-chat" &&
            tab.accountId === accountId &&
            tab.conversationId === id,
        )
    ) {
      openSideChatView(accountId, ownerId, side, {
        activate: false,
        reveal: false,
      });
    }
  }
}

/** One durable create intent per account/host until the server receipt is known. */
export function createSideChat(
  accountId: string,
  ownerId: string,
): Promise<Conversation> {
  if (
    !ownerId ||
    !isCurrentAccount(accountId) ||
    !useAuthStore.getState().sessionVerified
  ) {
    return Promise.reject(new Error("请先连接服务并打开一个已保存的对话"));
  }
  const key = JSON.stringify([accountId, ownerId]);
  const pending = creating.get(key);
  if (pending) return pending;
  const leaf = `side-chat-create:${encodeURIComponent(accountId)}`;
  const stored = conversationUiGet<unknown>(ownerId, leaf);
  const clientRequestId =
    typeof stored === "string" && stored ? stored : crypto.randomUUID();
  const owner = getConversations().find((row) => row.id === ownerId);
  // A side chat born from a local bare chat runs in that chat's container root.
  // Folder chats inherit the project workspace instead and must not copy local_* columns.
  const localContainerRootId = owner?.folderId
    ? null
    : (owner?.localContainerRootId ?? owner?.localRootId ?? null);
  conversationUiSet(ownerId, leaf, clientRequestId);
  const request = createEmptyConversation({
    title: "旁聊",
    sideChatOwnerId: ownerId,
    clientRequestId,
    localContainerRootId,
  })
    .then((side) => {
      if (side.sideChatOwnerId !== ownerId || side.id === ownerId)
        throw new Error("旁聊身份与创建请求不符");
      conversationUiRemove(ownerId, leaf);
      if (isCurrentAccount(accountId)) {
        upsertConversationFront(side);
        openSideChatView(accountId, ownerId, side);
      }
      return side;
    })
    .finally(() => {
      if (creating.get(key) === request) creating.delete(key);
    });
  creating.set(key, request);
  return request;
}

/** Shortcut / slash-command entry: create a side chat for the focused conversation. */
export function createSideChatForCurrentConversation(
  ownerId?: string,
): Promise<Conversation> {
  const auth = useAuthStore.getState();
  if (auth.status !== "authenticated" || !auth.user?.id) {
    return Promise.reject(new Error("请先连接服务并打开一个已保存的对话"));
  }
  const targetId =
    ownerId ?? useConversationStore.getState().currentConversationId;
  if (!targetId) return Promise.reject(new Error("请先打开一个对话"));
  const owner = getConversations().find((row) => row.id === targetId);
  if (owner?.sideChatOwnerId) {
    return Promise.reject(new Error("旁聊内不能再开旁聊"));
  }
  return createSideChat(auth.user.id, targetId);
}
