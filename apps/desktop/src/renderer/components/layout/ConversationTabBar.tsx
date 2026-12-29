import { IconButton } from "@/components/ui";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SimpleTooltip } from "@/components/ui/tooltip";
import {
  useConversations,
  useGroupedConversationsSettled,
  useRenameConversation,
} from "@/hooks/useConversations";
import { conversationLocationId } from "@/lib/conversationLocation";
import { canOpenBeside } from "@/lib/conversationSplit";
import { closeConversationTab } from "@/lib/conversationTabActions";
import { startNewConversation } from "@/lib/newConversation";
import { notifyInfo, notifyWarning } from "@/lib/toast";
import { useNarrowLayout } from "@/lib/useNarrowLayout";
import { cn } from "@/lib/utils";
import { type Conversation, useConversationStore } from "@/stores/conversation";
import { useConversationSplitStore } from "@/stores/conversationSplit";
import {
  type ConversationTab,
  MAX_CONVERSATION_TABS,
  conversationTabPath,
  useConversationTabsStore,
} from "@/stores/conversationTabs";
import { Pencil, Pin, Plus, X } from "lucide-react";
import {
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ConversationTabMenu } from "./ConversationTabMenu";
import {
  type ConversationTabStatus,
  useConversationTabStatus,
} from "./useConversationTabStatus";

const STATUS_LABEL: Record<ConversationTabStatus, string> = {
  idle: "空闲",
  running: "运行中",
  awaiting: "等待你",
  completed: "完成",
  failed: "失败",
};

interface TabItemProps {
  tab: ConversationTab;
  active: boolean;
  conversation: Conversation | undefined;
  canClose: boolean;
  canCloseOthers: boolean;
  canCloseLeft: boolean;
  canCloseRight: boolean;
  dragging: boolean;
  dropSide: "left" | "right" | null;
  onActivate: () => void;
  onNewTab: () => void;
  onTogglePinTab: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onCloseLeft: () => void;
  onCloseRight: () => void;
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  tabRef: (element: HTMLDivElement | null) => void;
}

function ConversationTabItem({
  tab,
  active,
  conversation,
  canClose,
  canCloseOthers,
  canCloseLeft,
  canCloseRight,
  dragging,
  dropSide,
  onActivate,
  onNewTab,
  onTogglePinTab,
  onClose,
  onCloseOthers,
  onCloseLeft,
  onCloseRight,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  tabRef,
}: TabItemProps) {
  const renameMutation = useRenameConversation();
  const split = useConversationSplitStore((s) => s.split);
  const roomFits = useConversationSplitStore((s) => s.roomFits);
  const currentId = useConversationStore((s) => s.currentConversationId);
  const isNarrow = useNarrowLayout();
  const focusedPaneId = split ? split.panes[split.focus] : currentId;
  const canBeside = tab.conversationId
    ? canOpenBeside(
        tab.conversationId,
        split,
        focusedPaneId,
        roomFits && !isNarrow,
      )
    : false;
  const title = conversation?.title ?? tab.title;
  const status = useConversationTabStatus(
    tab.conversationId ?? "",
    conversation?.localContainerRootId,
  );
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraftTitle(title);
  }, [title, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const commitRename = () => {
    const next = draftTitle.trim();
    setEditing(false);
    if (!next || next === title || !tab.conversationId) return;
    renameMutation.mutate({ id: tab.conversationId, title: next });
    useConversationTabsStore.getState().updateTab(tab.id, { title: next });
  };

  const handleActivate = () => {
    if (editing) return;
    onActivate();
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={tabRef}
          role="tab"
          aria-selected={active}
          aria-label={`${title}（${STATUS_LABEL[status]}${tab.pinned ? "，已固定" : ""}）`}
          title={`${title} · ${STATUS_LABEL[status]}${tab.pinned ? " · 已固定" : ""}`}
          tabIndex={active ? 0 : -1}
          data-testid={`conversation-tab-${tab.id}`}
          data-tab-active={active ? "true" : "false"}
          data-tab-status={status}
          data-tab-pinned={tab.pinned ? "true" : "false"}
          draggable={!editing}
          onClick={handleActivate}
          onAuxClick={(event) => {
            if (event.button === 1 && canClose) {
              event.preventDefault();
              onClose();
            }
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            if (tab.conversationId) {
              setDraftTitle(title);
              setEditing(true);
            }
          }}
          onKeyDown={(event) => {
            if (editing) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              handleActivate();
            }
          }}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onDragEnd={onDragEnd}
          className={cn(
            "group relative flex h-[30px] shrink-0 cursor-default select-none items-center gap-1 rounded-lg border border-transparent text-xs outline-none transition-colors",
            "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            tab.pinned
              ? "min-w-9 justify-center px-2"
              : cn(
                  "min-w-0 max-w-[240px] justify-start pl-2",
                  canClose ? "pr-6" : "pr-2",
                ),
            active
              ? "border-border bg-card text-foreground"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            status === "awaiting" && "bg-warning/[0.08]",
            editing && "min-w-[160px] pr-2",
            dragging && "opacity-50",
          )}
        >
          {editing ? (
            <input
              ref={inputRef}
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              onBlur={commitRename}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(false);
                  setDraftTitle(title);
                }
              }}
              aria-label="标签标题"
              className="h-6 min-w-0 flex-1 rounded-lg border border-border bg-background px-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          ) : (
            <>
              {tab.pinned ? (
                <span
                  aria-hidden
                  className={cn(
                    "flex shrink-0 items-center justify-center",
                    status === "running" && "tab-status-pulse text-primary",
                    status === "awaiting" && "text-warning",
                    status === "failed" && "text-destructive",
                    status === "completed" && "text-success",
                    status === "idle" && "text-muted-foreground",
                  )}
                >
                  <Pin size={14} />
                </span>
              ) : (
                <span
                  className={cn(
                    "min-w-0 truncate",
                    status === "running" && "text-primary",
                    status === "awaiting" && "text-warning",
                    status === "failed" && "text-destructive",
                    status === "completed" && "text-success",
                  )}
                >
                  {title}
                </span>
              )}
            </>
          )}
          {canClose && !tab.pinned && !editing && (
            <button
              type="button"
              aria-label={`关闭 ${title}`}
              title="关闭标签"
              className="absolute right-1 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded bg-card text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100 group-focus-visible:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                onClose();
              }}
            >
              <X size={12} />
            </button>
          )}
          {dropSide && (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-1 w-0.5 bg-primary",
                dropSide === "left" ? "left-0" : "right-0",
              )}
            />
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ConversationTabMenu
          tab={tab}
          conversation={conversation}
          canClose={canClose}
          canCloseOthers={canCloseOthers}
          canCloseLeft={canCloseLeft}
          canCloseRight={canCloseRight}
          canBeside={canBeside}
          onRename={() => {
            setDraftTitle(title);
            setEditing(true);
          }}
          onNewTab={onNewTab}
          onTogglePinTab={onTogglePinTab}
          onClose={onClose}
          onCloseOthers={onCloseOthers}
          onCloseLeft={onCloseLeft}
          onCloseRight={onCloseRight}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ConversationTabBar({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isNarrow = useNarrowLayout();
  const conversations = useConversations();
  const settled = useGroupedConversationsSettled();
  const tabs = useConversationTabsStore((s) => s.tabs);
  const activeTabId = useConversationTabsStore((s) => s.activeTabId);
  const conversationId = conversationLocationId(pathname);
  const isDraftRoute = pathname === "/";
  const isConversationRoute = isDraftRoute || conversationId !== null;
  const conversationById = useMemo(
    () => new Map(conversations.map((item) => [item.id, item])),
    [conversations],
  );
  const canClose = tabs.length > 1;

  useEffect(() => {
    if (!isConversationRoute) return;
    const store = useConversationTabsStore.getState();
    if (conversationId) store.syncRoute(conversationId);
    else store.syncRoute(null);
  }, [conversationId, isConversationRoute]);

  useEffect(() => {
    const store = useConversationTabsStore.getState();
    for (const tab of tabs) {
      if (!tab.conversationId) continue;
      const conversation = conversationById.get(tab.conversationId);
      if (conversation && conversation.title !== tab.title) {
        store.updateTab(tab.id, { title: conversation.title });
      }
    }
  }, [conversationById, tabs]);

  useEffect(() => {
    if (!settled) return;
    const store = useConversationTabsStore.getState();
    for (const tab of tabs) {
      if (!tab.conversationId) continue;
      if (conversationById.has(tab.conversationId)) continue;
      const result = store.removeConversation(tab.conversationId);
      if (result?.wasActive) {
        const next = result.nextActiveId
          ? useConversationTabsStore
              .getState()
              .tabs.find((item) => item.id === result.nextActiveId)
          : null;
        navigate(next ? conversationTabPath(next) : "/conversations");
      }
    }
  }, [conversationById, navigate, settled, tabs]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const updateEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || tabs.length === 0) return;
    updateEdges();
    el.addEventListener("scroll", updateEdges, { passive: true });
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateEdges)
        : null;
    observer?.observe(el);
    window.addEventListener("resize", updateEdges);
    return () => {
      el.removeEventListener("scroll", updateEdges);
      observer?.disconnect();
      window.removeEventListener("resize", updateEdges);
    };
  }, [updateEdges, tabs.length]);

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    side: "left" | "right";
  } | null>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());

  const handleActivate = (tab: ConversationTab) => {
    useConversationTabsStore.getState().activateTab(tab.id);
    navigate(conversationTabPath(tab));
  };

  const handleClose = (tab: ConversationTab) => {
    closeConversationTab(tab.id, navigate);
  };

  const handleCloseOthers = (tab: ConversationTab) => {
    const store = useConversationTabsStore.getState();
    const wasActive = store.activeTabId === tab.id;
    const closed = store.closeOthers(tab.id);
    if (closed.length === 0) return;
    if (!wasActive) navigate(conversationTabPath(tab));
    notifyInfo(`已关闭 ${closed.length} 个标签`, { duration: 3000 });
  };

  const handleCloseLeft = (tab: ConversationTab) => {
    const store = useConversationTabsStore.getState();
    const activeId = store.activeTabId;
    const closed = store.closeLeft(tab.id);
    if (closed.length === 0) return;
    if (closed.some((item) => item.id === activeId)) {
      navigate(conversationTabPath(tab));
    }
    notifyInfo(`已关闭 ${closed.length} 个标签`, { duration: 3000 });
  };

  const handleCloseRight = (tab: ConversationTab) => {
    const store = useConversationTabsStore.getState();
    const activeId = store.activeTabId;
    const closed = store.closeRight(tab.id);
    if (closed.length === 0) return;
    if (closed.some((item) => item.id === activeId)) {
      navigate(conversationTabPath(tab));
    }
    notifyInfo(`已关闭 ${closed.length} 个标签`, { duration: 3000 });
  };

  const handleTogglePinTab = (tab: ConversationTab) => {
    useConversationTabsStore.getState().togglePinned(tab.id);
  };

  const handleNewTab = () => {
    const store = useConversationTabsStore.getState();
    const draft = store.tabs.find((tab) => tab.conversationId === null);
    if (draft) {
      handleActivate(draft);
      return;
    }
    if (store.tabs.length >= MAX_CONVERSATION_TABS) {
      notifyWarning("先关闭一些标签");
      return;
    }
    startNewConversation(navigate);
  };

  const handleDragStart = (
    event: DragEvent<HTMLDivElement>,
    tab: ConversationTab,
  ) => {
    setDraggingId(tab.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", tab.id);
  };

  const handleDragOver = (
    event: DragEvent<HTMLDivElement>,
    tab: ConversationTab,
  ) => {
    if (!draggingId || draggingId === tab.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const side = event.clientX < rect.left + rect.width / 2 ? "left" : "right";
    setDropTarget((prev) =>
      prev?.id === tab.id && prev.side === side ? prev : { id: tab.id, side },
    );
  };

  const handleDrop = (
    event: DragEvent<HTMLDivElement>,
    tab: ConversationTab,
  ) => {
    event.preventDefault();
    const store = useConversationTabsStore.getState();
    if (!draggingId || draggingId === tab.id) {
      setDraggingId(null);
      setDropTarget(null);
      return;
    }
    const fromIndex = store.tabs.findIndex((item) => item.id === draggingId);
    const targetIndex = store.tabs.findIndex((item) => item.id === tab.id);
    if (fromIndex < 0 || targetIndex < 0) {
      setDraggingId(null);
      setDropTarget(null);
      return;
    }
    let insertIndex = targetIndex + (dropTarget?.side === "right" ? 1 : 0);
    if (fromIndex < insertIndex) insertIndex -= 1;
    store.reorderTabs(draggingId, insertIndex);
    setDraggingId(null);
    setDropTarget(null);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length === 0) return;
    const currentIndex = Math.max(
      0,
      tabs.findIndex((tab) => tab.id === activeTabId),
    );
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = tabs[nextIndex];
    if (!next) return;
    handleActivate(next);
    tabRefs.current.get(next.id)?.focus();
  };

  const maskImage =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? "transparent" : "black"} 0, black 16px, black calc(100% - 16px), ${edges.right ? "transparent" : "black"} 100%)`
      : undefined;

  if (isNarrow) return null;
  if (!isConversationRoute) return null;

  return (
    <div
      className={
        embedded
          ? "flex h-10 min-w-0 flex-1 items-stretch [-webkit-app-region:no-drag]"
          : "flex h-9 shrink-0 items-stretch border-b border-border bg-background [-webkit-app-region:no-drag]"
      }
      data-testid="conversation-tab-bar"
    >
      <div
        ref={scrollRef}
        role="tablist"
        aria-label="会话标签"
        className="scrollbar-hidden flex min-w-0 flex-1 items-center overflow-x-auto"
        style={{ maskImage, WebkitMaskImage: maskImage }}
        onWheel={(event) => {
          if (event.shiftKey) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            event.currentTarget.scrollLeft += event.deltaY;
          }
        }}
        onKeyDown={onTabListKeyDown}
      >
        {tabs.map((tab, index) => {
          const next = tabs[index + 1];
          const showDivider = tab.pinned && next && !next.pinned;
          return (
            <Fragment key={tab.id}>
              <ConversationTabItem
                tab={tab}
                active={tab.id === activeTabId}
                conversation={
                  tab.conversationId
                    ? conversationById.get(tab.conversationId)
                    : undefined
                }
                canClose={canClose}
                canCloseOthers={tabs.some(
                  (item) => item.id !== tab.id && !item.pinned,
                )}
                canCloseLeft={tabs.slice(0, index).some((item) => !item.pinned)}
                canCloseRight={tabs
                  .slice(index + 1)
                  .some((item) => !item.pinned)}
                dragging={draggingId === tab.id}
                dropSide={dropTarget?.id === tab.id ? dropTarget.side : null}
                onActivate={() => handleActivate(tab)}
                onNewTab={handleNewTab}
                onTogglePinTab={() => handleTogglePinTab(tab)}
                onClose={() => handleClose(tab)}
                onCloseOthers={() => handleCloseOthers(tab)}
                onCloseLeft={() => handleCloseLeft(tab)}
                onCloseRight={() => handleCloseRight(tab)}
                onDragStart={(event) => handleDragStart(event, tab)}
                onDragOver={(event) => handleDragOver(event, tab)}
                onDrop={(event) => handleDrop(event, tab)}
                onDragEnd={handleDragEnd}
                tabRef={(element) => {
                  if (element) tabRefs.current.set(tab.id, element);
                  else tabRefs.current.delete(tab.id);
                }}
              />
              {showDivider && (
                <span
                  aria-hidden
                  className="mx-1 h-4 w-px shrink-0 bg-border"
                />
              )}
            </Fragment>
          );
        })}
      </div>
      <div className="flex shrink-0 items-center gap-1 px-2">
        <button
          type="button"
          className="inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground transition-colors hover:bg-accent/50"
          onClick={handleNewTab}
          title="新建标签 (Ctrl/Cmd+T)"
        >
          <Pencil size={14} />
          <span>新会话</span>
        </button>
        <SimpleTooltip label="新建标签 (Ctrl/Cmd+T)">
          <IconButton size="sm" aria-label="新建标签" onClick={handleNewTab}>
            <Plus size={14} />
          </IconButton>
        </SimpleTooltip>
      </div>
    </div>
  );
}
