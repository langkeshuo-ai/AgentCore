/**
 * [INPUT]: Persisted message origin projected by the server (MessageDetail.origin).
 * [OUTPUT]: isSideChatMaterial / filterTimelineMessages — hide auto-synced side-chat material rows.
 * [POS]: Chat timeline filter; backend context still carries the material rows.
 */

export const SIDE_CHAT_DELIVERY_ORIGIN = "side_chat_delivery";

/** 旁聊自动同步资料是后台同步产物，不在聊天流里渲染。 */
export function isSideChatMaterial(message: {
  origin?: string | null;
}): boolean {
  return message.origin === SIDE_CHAT_DELIVERY_ORIGIN;
}

/** 聊天流可见消息：排除后台同步资料与尚未落定的待发用户消息。 */
export function filterTimelineMessages<
  T extends { id: string; role: string; origin?: string | null },
>(messages: T[], held: ReadonlySet<string>): T[] {
  return messages.filter(
    (message) =>
      !isSideChatMaterial(message) &&
      (held.size === 0 || message.role !== "user" || !held.has(message.id)),
  );
}
