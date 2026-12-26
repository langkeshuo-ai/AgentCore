import { MoveConversationDialog } from "@/components/conversation/MoveConversationDialog";
import { CreateChildConversationDialog } from "@/components/sidebar/CreateChildConversationDialog";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  useArchiveConversation,
  useDeleteConversation,
  useRestoreConversation,
  useTogglePin,
  useUnarchiveConversation,
} from "@/hooks/useConversations";
import { useFolders } from "@/hooks/useFolders";
import { copyText } from "@/lib/clipboard";
import {
  DELETE_CONVERSATION_LABEL,
  notifyConversationDeleted,
} from "@/lib/conversationDeleteCopy";
import { openConversationBeside } from "@/lib/conversationSplitActions";
import { isMac } from "@/lib/platform";
import { notifyError, notifyInfo } from "@/lib/toast";
import {
  type ExportFormat,
  exportConversation,
} from "@/services/conversations";
import { type Conversation, useConversationStore } from "@/stores/conversation";
import type { ConversationTab } from "@/stores/conversationTabs";
import { useShareStore } from "@/stores/share";
import {
  Archive,
  ChevronsLeft,
  ChevronsRight,
  Columns2,
  Download,
  FileJson,
  FolderOpen,
  GitBranchPlus,
  Link2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Share2,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

function shortcutLabel(key: string, shift = false): string {
  if (isMac) return `${shift ? "⇧" : ""}⌘${key}`;
  return `${shift ? "Ctrl+Shift+" : "Ctrl+"}${key}`;
}

interface ConversationTabMenuProps {
  tab: ConversationTab;
  conversation: Conversation | undefined;
  canClose: boolean;
  canCloseOthers: boolean;
  canCloseLeft: boolean;
  canCloseRight: boolean;
  canBeside: boolean;
  onRename: () => void;
  onNewTab: () => void;
  onTogglePinTab: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onCloseLeft: () => void;
  onCloseRight: () => void;
}

export function ConversationTabMenu({
  tab,
  conversation,
  canClose,
  canCloseOthers,
  canCloseLeft,
  canCloseRight,
  canBeside,
  onRename,
  onNewTab,
  onTogglePinTab,
  onClose,
  onCloseOthers,
  onCloseLeft,
  onCloseRight,
}: ConversationTabMenuProps) {
  const navigate = useNavigate();
  const switchConversation = useConversationStore((s) => s.switchConversation);
  const dropConversationRuntime = useConversationStore(
    (s) => s.dropConversationRuntime,
  );
  const pinMutation = useTogglePin();
  const archiveMutation = useArchiveConversation();
  const unarchiveMutation = useUnarchiveConversation();
  const deleteMutation = useDeleteConversation();
  const restoreMutation = useRestoreConversation();
  const folders = useFolders();
  const [moving, setMoving] = useState(false);
  const [creatingChild, setCreatingChild] = useState(false);

  const toggleConversationPin = () => {
    if (!conversation) return;
    pinMutation.mutate(
      { id: conversation.id, pinned: !conversation.pinned },
      { onError: (err) => notifyError(err, "操作失败") },
    );
  };

  const handleArchive = async () => {
    if (!conversation) return;
    const title = conversation.title;
    try {
      await archiveMutation.mutateAsync(conversation.id);
    } catch (err) {
      notifyError(err, "归档失败");
      return;
    }
    dropConversationRuntime(conversation.id);
    notifyInfo("已归档", {
      description: title,
      duration: 5000,
      action: {
        label: "撤销",
        onClick: () => {
          unarchiveMutation.mutate(conversation.id, {
            onError: (err) => notifyError(err, "取消归档失败"),
          });
        },
      },
    });
  };

  const handleDelete = async () => {
    if (!conversation) return;
    const title = conversation.title;
    try {
      await deleteMutation.mutateAsync(conversation.id);
    } catch (err) {
      notifyError(err, "删除失败");
      return;
    }
    dropConversationRuntime(conversation.id);
    notifyConversationDeleted(title, () =>
      restoreMutation.mutate(conversation.id),
    );
  };

  const handleExport = async (format: ExportFormat) => {
    if (!conversation) return;
    try {
      await exportConversation(conversation.id, format);
    } catch (err) {
      notifyError(err, "导出失败");
    }
  };

  const handleCopyLink = async () => {
    if (!tab.conversationId) return;
    const base = window.location.href.split("#")[0];
    const ok = await copyText(`${base}#/conversations/${tab.conversationId}`);
    if (ok) notifyInfo("已复制链接");
    else notifyError("复制失败");
  };

  return (
    <>
      <ContextMenuItem onSelect={onTogglePinTab}>
        {tab.pinned ? (
          <PinOff size={14} className="shrink-0" />
        ) : (
          <Pin size={14} className="shrink-0" />
        )}
        <span className="flex-1 truncate">
          {tab.pinned ? "取消固定标签" : "固定标签"}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {shortcutLabel("P", true)}
        </span>
      </ContextMenuItem>
      <ContextMenuItem onSelect={onNewTab}>
        <Plus size={14} className="shrink-0" />
        <span className="flex-1 truncate">新建标签</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {shortcutLabel("T")}
        </span>
      </ContextMenuItem>
      {tab.conversationId && (
        <ContextMenuItem onSelect={() => void handleCopyLink()}>
          <Link2 size={14} className="shrink-0" />
          <span className="flex-1 truncate">复制链接</span>
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem disabled={!canClose} onSelect={onClose}>
        <X size={14} className="shrink-0" />
        <span className="flex-1 truncate">关闭标签</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {shortcutLabel("W")}
        </span>
      </ContextMenuItem>
      <ContextMenuItem disabled={!canCloseOthers} onSelect={onCloseOthers}>
        <XCircle size={14} className="shrink-0" />
        <span className="flex-1 truncate">关闭其他标签</span>
      </ContextMenuItem>
      <ContextMenuItem disabled={!canCloseLeft} onSelect={onCloseLeft}>
        <ChevronsLeft size={14} className="shrink-0" />
        <span className="flex-1 truncate">关闭左侧标签</span>
      </ContextMenuItem>
      <ContextMenuItem disabled={!canCloseRight} onSelect={onCloseRight}>
        <ChevronsRight size={14} className="shrink-0" />
        <span className="flex-1 truncate">关闭右侧标签</span>
      </ContextMenuItem>
      {conversation && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onRename}>
            <Pencil size={14} className="shrink-0" />
            <span className="flex-1 truncate">重命名</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setMoving(true)}>
            <FolderOpen size={14} className="shrink-0" />
            <span className="flex-1 truncate">移到文件夹…</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleArchive()}>
            <Archive size={14} className="shrink-0" />
            <span className="flex-1 truncate">归档</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={toggleConversationPin}>
            {conversation.pinned ? (
              <PinOff size={14} className="shrink-0" />
            ) : (
              <Pin size={14} className="shrink-0" />
            )}
            <span className="flex-1 truncate">
              {conversation.pinned ? "取消置顶" : "置顶"}
            </span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          {canBeside && (
            <ContextMenuItem
              onSelect={() => openConversationBeside(conversation.id, navigate)}
            >
              <Columns2 size={14} className="shrink-0" />
              <span className="flex-1 truncate">在旁边打开</span>
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => setCreatingChild(true)}>
            <GitBranchPlus size={14} className="shrink-0" />
            <span className="flex-1 truncate">新建子会话</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => useShareStore.getState().open(conversation.id)}
          >
            <Share2 size={14} className="shrink-0" />
            <span className="flex-1 truncate">分享…</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleExport("md")}>
            <Download size={14} className="shrink-0" />
            <span className="flex-1 truncate">导出 Markdown</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleExport("json")}>
            <FileJson size={14} className="shrink-0" />
            <span className="flex-1 truncate">导出 JSON</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="danger"
            onSelect={() => void handleDelete()}
          >
            <Trash2 size={14} className="shrink-0" />
            <span className="flex-1 truncate">{DELETE_CONVERSATION_LABEL}</span>
          </ContextMenuItem>
        </>
      )}
      {moving && conversation && (
        <MoveConversationDialog
          conversationId={conversation.id}
          conversationTitle={conversation.title}
          currentFolderId={conversation.folderId ?? null}
          folders={folders}
          onClose={() => setMoving(false)}
        />
      )}
      {creatingChild && conversation && (
        <CreateChildConversationDialog
          parent={conversation}
          onClose={() => setCreatingChild(false)}
          onCreated={(child) => {
            setCreatingChild(false);
            switchConversation(child.id);
            navigate(`/conversations/${child.id}`);
          }}
        />
      )}
    </>
  );
}
