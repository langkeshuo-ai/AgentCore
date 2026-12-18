import { Button, Input } from "@/components/ui";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  getConversations,
  patchConversationCache,
  useRenameConversation,
} from "@/hooks/useConversations";
import { notifyError } from "@/lib/toast";
import { detachSideChat } from "@/services/conversations";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import type { SideChatDetailTab } from "@/stores/sidePanel/types";
import { type ReactElement, useId, useRef, useState } from "react";

/** Tab actions always address the captured conversation, never the page focus. */
export function SideChatTabMenu({
  tab,
  onClose,
  children,
}: {
  tab: SideChatDetailTab;
  onClose: () => void;
  children: ReactElement;
}) {
  const verified = useAuthStore((state) => state.sessionVerified);
  const rename = useRenameConversation();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(tab.title);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const titleId = useId();
  const sameAccount = () => {
    const auth = useAuthStore.getState();
    return auth.status === "authenticated" && auth.user?.id === tab.accountId;
  };
  const canAct = () =>
    sameAccount() &&
    useAuthStore.getState().sessionVerified &&
    useConversationStore.getState().currentConversationId ===
      tab.ownerConversationId &&
    getConversations().some(
      (row) =>
        row.id === tab.conversationId &&
        row.sideChatOwnerId === tab.ownerConversationId,
    );
  const perform = async (action: "rename" | "detach") => {
    if (inFlight.current || !canAct() || (action === "rename" && !title.trim()))
      return;
    inFlight.current = true;
    setPending(true);
    try {
      if (action === "rename") {
        await rename.mutateAsync({
          id: tab.conversationId,
          title: title.trim(),
        });
        if (sameAccount()) setEditing(false);
      } else {
        const detached = await detachSideChat(tab.conversationId);
        if (
          detached.id !== tab.conversationId ||
          detached.parentConversationId != null ||
          detached.sideChatOwnerId != null ||
          detached.sideChatSaved !== true
        ) {
          throw new Error("分离回执的会话身份不符");
        }
        if (sameAccount()) {
          // A summary receipt does not count history or replace loaded config.
          patchConversationCache(tab.conversationId, {
            parentConversationId: null,
            sideChatOwnerId: null,
            sideChatSaved: true,
          });
          onClose();
        }
      }
    } catch (error) {
      if (sameAccount())
        notifyError(error instanceof Error ? error.message : "旁聊操作失败");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            disabled={pending || !verified}
            onSelect={() => {
              if (!canAct()) return;
              setTitle(tab.title);
              setEditing(true);
            }}
          >
            Rename side chat
          </ContextMenuItem>
          <ContextMenuItem
            disabled={pending || !verified}
            onSelect={() => void perform("detach")}
          >
            分离到顶层
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onClose}>关闭侧边聊天</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Dialog
        open={editing}
        onOpenChange={(open) => {
          if (!inFlight.current) setEditing(open);
        }}
      >
        <DialogContent size="md" showClose={!pending}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void perform("rename");
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename side chat</DialogTitle>
              <DialogDescription>
                仅修改此旁聊名称，保留历史和配置。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <label htmlFor={titleId} className="flex flex-col gap-2 text-sm">
                旁聊名称
                <Input
                  id={titleId}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  disabled={pending}
                />
              </label>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setEditing(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={pending || !verified || !title.trim()}
              >
                {pending ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
