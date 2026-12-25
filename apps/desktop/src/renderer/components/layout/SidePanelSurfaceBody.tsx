import { ActivityPanel } from "@/components/activity/ActivityPanel";
import { FileTabSurface } from "@/components/layout/FileTabSurface";
import { useChatPaneId } from "@/lib/chatPane";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { useActiveMessageContent } from "@/stores/conversation";
import { usePendingApprovals } from "@/stores/interactions";
import {
  ACTIVITY_TAB_ID,
  CHANGES_TAB_ID,
  WORKSPACE_TAB_ID,
  sidePanelConversationId,
  useSidePanelStore,
} from "@/stores/sidePanel";
import { type ReactNode, Suspense, lazy } from "react";

const WorkspaceMode = lazy(() =>
  import("@/components/workspace/WorkspacePanel").then((m) => ({
    default: m.WorkspaceMode,
  })),
);
const ApprovalPrompt = lazy(() =>
  import("@/components/chat/ApprovalPrompt").then((m) => ({
    default: m.ApprovalPrompt,
  })),
);
const Markdown = lazy(() =>
  import("@/components/chat/Markdown").then((m) => ({
    default: m.Markdown,
  })),
);
const RunDetailScroll = lazy(() =>
  import("@/components/chat/detail/RunDetailScroll").then((m) => ({
    default: m.RunDetailScroll,
  })),
);
const ConversationChangesPanel = lazy(() =>
  import("@/components/workspace/ConversationChangesPanel").then((m) => ({
    default: m.ConversationChangesPanel,
  })),
);

/**
 * Tab body shared by the docked SidePanel and in-app floats (UX §四).
 * Keep chrome-free so the same surface renders in either host.
 */
export function SidePanelSurfaceBody({
  tabId,
  /** Float hosts surface pending tool approvals in-panel (not only chat bottom bar). */
  showApprovals = false,
}: {
  tabId: string;
  showApprovals?: boolean;
}) {
  const fallback = useChatPaneId();
  const conversationId = useSidePanelStore((s) =>
    sidePanelConversationId(s, tabId, fallback),
  );
  return (
    <ChatPaneProvider id={conversationId}>
      <ScopedSurfaceBody tabId={tabId} showApprovals={showApprovals} />
    </ChatPaneProvider>
  );
}

function ScopedSurfaceBody({
  tabId,
  showApprovals,
}: { tabId: string; showApprovals: boolean }) {
  const tabs = useSidePanelStore((s) => s.tabs);
  const closeTab = useSidePanelStore((s) => s.closeTab);
  const paneConversationId = useChatPaneId();

  const tab =
    tabId === WORKSPACE_TAB_ID || tabId === CHANGES_TAB_ID
      ? null
      : (tabs.find((t) => t.id === tabId) ?? null);

  const contentMessageId =
    tab?.kind === "content" ? tab.contentMessageId : null;
  const contentTabText = useActiveMessageContent(contentMessageId);
  const simplePromptId =
    tab?.kind === "simple-turn" ? tab.promptMessageId : null;
  const simpleAnswerId =
    tab?.kind === "simple-turn" ? tab.answerMessageId : null;
  const simplePromptText = useActiveMessageContent(simplePromptId);
  const simpleAnswerText = useActiveMessageContent(simpleAnswerId);

  let body: ReactNode = null;

  if (tabId === ACTIVITY_TAB_ID) {
    body = <ActivityPanel />;
  } else if (tabId === WORKSPACE_TAB_ID) {
    body = (
      <Suspense fallback={null}>
        <WorkspaceMode />
      </Suspense>
    );
  } else if (tabId === CHANGES_TAB_ID) {
    body = (
      <Suspense fallback={null}>
        <ConversationChangesPanel />
      </Suspense>
    );
  } else if (tab?.kind === "run") {
    body = (
      <Suspense fallback={null}>
        <RunDetailScroll
          key={`${tab.id}:${tab.conversationId ?? ""}:${tab.runId}`}
          messageId={tab.messageId}
          runId={tab.runId}
        />
      </Suspense>
    );
  } else if (tab?.kind === "file") {
    body = (
      <FileTabSurface
        path={tab.path}
        name={tab.name}
        workspaceId={tab.workspaceId}
        channel={tab.channel}
        tabId={tab.id}
        onClose={() => closeTab(tab.id)}
      />
    );
  } else if (tab?.kind === "content") {
    body = (
      <div className="absolute inset-0 overflow-y-auto p-4">
        <Suspense fallback={null}>
          <Markdown content={contentTabText} />
        </Suspense>
      </div>
    );
  } else if (tab?.kind === "simple-turn") {
    body = (
      <div className="absolute inset-0 overflow-y-auto p-4">
        <Suspense fallback={null}>
          <section className="space-y-2">
            <h3 className="text-xs font-medium text-muted-foreground">提问</h3>
            <Markdown content={simplePromptText || "（无提问）"} />
          </section>
          <section className="mt-6 space-y-2 border-t border-border pt-6">
            <h3 className="text-xs font-medium text-muted-foreground">回答</h3>
            <Markdown
              content={
                simpleAnswerText ||
                (simpleAnswerId ? "（生成中…）" : "（无回答）")
              }
            />
          </section>
        </Suspense>
      </div>
    );
  }

  if (!showApprovals) return body;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden">{body}</div>
      <FloatApprovalStrip conversationId={paneConversationId} />
    </div>
  );
}

function FloatApprovalStrip({
  conversationId,
}: {
  conversationId: string | null;
}) {
  const pending = usePendingApprovals(conversationId);
  if (pending.length === 0) return null;
  return (
    <div className="shrink-0 border-t border-border bg-card">
      <Suspense fallback={null}>
        <ApprovalPrompt />
      </Suspense>
    </div>
  );
}
