import { conversationTreeRows } from "@/lib/sidebarRailVisibility";
import type { Conversation } from "@/stores/conversation";
import { ConversationItem } from "./ConversationItem";

/** One selected rail zone; no second visibility or collapse state. */
export function ConversationTree({
  conversations,
  groupIsLocal,
  className,
  onActivate,
}: {
  conversations: readonly Conversation[];
  groupIsLocal?: boolean;
  className?: string;
  onActivate?: () => void;
}) {
  return conversationTreeRows(conversations).map(({ conversation, depth }) => (
    <div
      key={conversation.id}
      style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}
    >
      <ConversationItem
        conversation={conversation}
        groupIsLocal={groupIsLocal}
        className={className}
        onActivate={onActivate}
      />
    </div>
  ));
}
