import { Button } from "@/components/ui";
import { useConversations } from "@/hooks/useConversations";
import { useChatPaneId } from "@/lib/chatPane";
import { notifyError } from "@/lib/toast";
import { createSideChatForCurrentConversation } from "@/services/sideChats";
import { restoreComposerDraft } from "@/stores/composer";
import { MessageSquare } from "lucide-react";
import { type RefObject, useCallback, useEffect, useState } from "react";

type SelectionState = { text: string; top: number; left: number };

export function quoteSelection(text: string): string {
  return `${text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n")}\n\n`;
}

function selectionElement(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}

/** Floating action for selected message text: open a side chat quoting it. */
export function SelectionSideChatAction({
  containerRef,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const conversationId = useChatPaneId();
  const conversations = useConversations();
  const isSideChat = Boolean(
    conversationId &&
      conversations.find((row) => row.id === conversationId)?.sideChatOwnerId,
  );
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [busy, setBusy] = useState(false);

  const update = useCallback(() => {
    const container = containerRef.current;
    const selected = window.getSelection();
    if (
      !conversationId ||
      isSideChat ||
      !container ||
      !selected ||
      selected.isCollapsed ||
      selected.rangeCount === 0
    ) {
      setSelection(null);
      return;
    }
    const text = selected.toString().trim();
    if (!text) {
      setSelection(null);
      return;
    }
    const range = selected.getRangeAt(0);
    const element = selectionElement(range.commonAncestorContainer);
    if (
      !element ||
      !container.contains(element) ||
      !element.closest("[data-message-id]") ||
      element.closest(
        "input, textarea, [contenteditable='true'], [contenteditable='plaintext-only']",
      )
    ) {
      setSelection(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelection(null);
      return;
    }
    setSelection({
      text,
      top: Math.max(8, rect.top - 8),
      left: Math.min(
        Math.max(80, window.innerWidth - 80),
        Math.max(80, rect.left + rect.width / 2),
      ),
    });
  }, [containerRef, conversationId, isSideChat]);

  useEffect(() => {
    const onMouseUp = () => window.setTimeout(update, 0);
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift" || event.shiftKey) update();
    };
    const onScroll = () => setSelection(null);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [update]);

  if (!selection || !conversationId || isSideChat) return null;

  return (
    <div
      className="fixed z-50 -translate-x-1/2 -translate-y-full"
      style={{ top: selection.top, left: selection.left }}
      data-testid="selection-side-chat-action"
    >
      <Button
        variant="outline"
        size="sm"
        className="shadow-md"
        disabled={busy}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          void createSideChatForCurrentConversation(conversationId)
            .then((side) => {
              restoreComposerDraft(side.id, {
                value: quoteSelection(selection.text),
                attachments: [],
                agentMentions: [],
              });
              window.getSelection()?.removeAllRanges();
              setSelection(null);
            })
            .catch((error: unknown) => notifyError(error, "创建旁聊失败"))
            .finally(() => setBusy(false));
        }}
      >
        <MessageSquare size={14} />
        在旁聊中提问
      </Button>
    </div>
  );
}
