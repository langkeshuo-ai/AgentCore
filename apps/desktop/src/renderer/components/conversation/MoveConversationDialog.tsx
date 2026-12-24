import { Button } from "@/components/ui";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMoveConversation } from "@/hooks/useConversations";
import { notifyError } from "@/lib/toast";
import { type FolderMeta, canWriteFolder } from "@/services/folders";
import { FolderOpen } from "lucide-react";

/**
 * 「移到文件夹」picker for an already-started conversation. Lists only folders the
 * caller can write to (viewer desks stay visible as a read-only explanation), skips
 * the current home, and offers a way back to 快速对话. The move changes membership
 * only; workspace files are never relocated.
 */
export function MoveConversationDialog({
  conversationId,
  conversationTitle,
  currentFolderId,
  folders,
  onClose,
}: {
  conversationId: string;
  conversationTitle: string;
  currentFolderId: string | null;
  folders: FolderMeta[];
  onClose: () => void;
}) {
  const move = useMoveConversation();
  const elsewhere = folders.filter((f) => f.id !== currentFolderId);
  const writable = elsewhere.filter(canWriteFolder);
  const readonly = elsewhere.filter((f) => !canWriteFolder(f));
  const busy = move.isPending;

  const choose = (folderId: string | null) => {
    if (busy) return;
    move.mutate(
      { id: conversationId, folderId },
      {
        onSuccess: () => onClose(),
        onError: (err) => notifyError(err, "移动失败"),
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="md" showClose={!busy}>
        <DialogHeader>
          <DialogTitle>移到文件夹</DialogTitle>
          <DialogDescription>
            选择「{conversationTitle}
            」要归入的文件夹。只移动对话，聊天记录保留；
            工作区里的文件不会跟着移动。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 pb-1">
          {currentFolderId !== null && (
            <Button
              type="button"
              variant="outline"
              size="md"
              className="w-full justify-start"
              disabled={busy}
              onClick={() => choose(null)}
            >
              <FolderOpen size={14} className="shrink-0" />
              <span>移出文件夹，回到快速对话</span>
            </Button>
          )}
          {writable.length > 0 ? (
            <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              {writable.map((folder) => (
                <Button
                  key={folder.id}
                  type="button"
                  variant="ghost"
                  size="md"
                  className="w-full justify-start"
                  disabled={busy}
                  onClick={() => choose(folder.id)}
                >
                  <FolderOpen size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {folder.name}
                  </span>
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              还没有可移入的文件夹。先在「我的文件」里新建一个文件夹。
            </p>
          )}
          {readonly.length > 0 && (
            <div className="space-y-1 border-t border-border pt-3">
              <p className="text-xs text-muted-foreground">
                只读共享文件夹不能移入：
              </p>
              <ul className="text-xs text-muted-foreground">
                {readonly.map((folder) => (
                  <li key={folder.id} className="truncate">
                    {folder.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="md"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
