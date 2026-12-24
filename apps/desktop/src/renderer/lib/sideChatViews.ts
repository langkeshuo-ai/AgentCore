import { type DetailTab, MAX_TABS } from "@/stores/sidePanel/types";
import { conversationUiGet, conversationUiSet } from "./uiStorage";

/** Local view references only. Server conversation metadata remains authoritative. */
export function readSideChatViews(
  accountId: string,
  ownerId: string,
): string[] {
  if (!accountId || !ownerId) return [];
  return cleanIds(
    conversationUiGet(
      ownerId,
      `side-chat-views:${encodeURIComponent(accountId)}`,
    ),
  );
}

export function writeSideChatViews(
  accountId: string,
  ownerId: string,
  ids: string[],
): void {
  if (!accountId || !ownerId) return;
  conversationUiSet(
    ownerId,
    `side-chat-views:${encodeURIComponent(accountId)}`,
    cleanIds(ids),
  );
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      ),
    ),
  ].slice(-MAX_TABS);
}

/** Store subscription covers close, reorder and cap eviction without touching runtimes. */
export function persistSideChatViews(
  previous: DetailTab[],
  next: DetailTab[],
): void {
  const groups = new Map<
    string,
    { accountId: string; ownerId: string; ids: string[] }
  >();
  for (const tab of [...previous, ...next]) {
    if (tab.kind !== "side-chat") continue;
    const key = JSON.stringify([tab.accountId, tab.ownerConversationId]);
    groups.set(key, {
      accountId: tab.accountId,
      ownerId: tab.ownerConversationId,
      ids: [],
    });
  }
  for (const tab of next) {
    if (tab.kind !== "side-chat") continue;
    groups
      .get(JSON.stringify([tab.accountId, tab.ownerConversationId]))
      ?.ids.push(tab.conversationId);
  }
  for (const { accountId, ownerId, ids } of groups.values()) {
    writeSideChatViews(accountId, ownerId, ids);
  }
}
