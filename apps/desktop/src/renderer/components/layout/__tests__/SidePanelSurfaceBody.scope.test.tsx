// @vitest-environment jsdom
import { SidePanelSurfaceBody } from "@/components/layout/SidePanelSurfaceBody";
import { useChatPaneId } from "@/lib/chatPane";
import { useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import {
  CHANGES_TAB_ID,
  WORKSPACE_TAB_ID,
  useSidePanelStore,
} from "@/stores/sidePanel";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { pending } = vi.hoisted(() => ({
  pending: vi.fn(() => [{ id: "approval" }]),
}));
vi.mock("@/stores/interactions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/interactions")>()),
  usePendingApprovals: pending,
}));
vi.mock("@/components/chat/ApprovalPrompt", () => ({
  ApprovalPrompt: () => <div>approval:{useChatPaneId()}</div>,
}));
vi.mock("@/components/chat/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("@/components/chat/detail/RunDetailScroll", () => ({
  RunDetailScroll: () => <div>run:{useChatPaneId()}</div>,
}));
vi.mock("@/components/layout/FileTabSurface", () => ({
  FileTabSurface: () => null,
}));
vi.mock("@/components/workspace/ConversationChangesPanel", () => ({
  ConversationChangesPanel: () => <div>changes:{useChatPaneId()}</div>,
}));
vi.mock("@/components/workspace/WorkspacePanel", () => ({
  WorkspaceMode: () => <div>workspace:{useChatPaneId()}</div>,
}));

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  useConversationStore.setState({
    currentConversationId: "other",
    byId: {
      owner: {
        ...EMPTY_RUNTIME,
        messages: [
          {
            id: "prompt",
            role: "user",
            content: "owner question",
            isStreaming: false,
            createdAt: "2026-12-07T00:00:00Z",
            executionId: null,
          },
          {
            id: "answer",
            role: "assistant",
            content: "owner answer",
            isStreaming: false,
            createdAt: "2026-12-07T00:00:00Z",
            executionId: null,
          },
        ],
      },
      other: { ...EMPTY_RUNTIME, messages: [] },
    },
  });
  useSidePanelStore.setState({
    tabs: [],
    activeTabId: "workspace",
    floats: [],
    workspaceConversationId: undefined,
    changesConversationId: undefined,
  });
});

describe("SidePanelSurfaceBody owner scope", () => {
  it("keeps an explicitly opened workspace attached to its selected task", async () => {
    useSidePanelStore.getState().showWorkspace("owner");
    render(<SidePanelSurfaceBody tabId={WORKSPACE_TAB_ID} />);
    expect(await screen.findByText("workspace:owner")).toBeTruthy();
  });

  it("resolves a changes deep link from its message rather than chat focus", async () => {
    useSidePanelStore.getState().showChanges("answer");
    render(<SidePanelSurfaceBody tabId={CHANGES_TAB_ID} />);
    expect(await screen.findByText("changes:owner")).toBeTruthy();
  });

  it("does not fall back to another chat for an explicitly empty changes owner", async () => {
    useSidePanelStore.getState().showChanges(null, null);
    render(<SidePanelSurfaceBody tabId={CHANGES_TAB_ID} />);
    expect(await screen.findByText("changes:")).toBeTruthy();
    expect(screen.queryByText("changes:other")).toBeNull();
  });
  it("reads a captured endpoint instead of the globally focused chat", async () => {
    useSidePanelStore.setState({
      tabs: [
        {
          kind: "content",
          id: "endpoint",
          title: "answer",
          messageId: "answer",
          contentMessageId: "answer",
          endpoint: "answer",
          conversationId: "owner",
        },
      ],
    });
    render(<SidePanelSurfaceBody tabId="endpoint" />);
    expect(await screen.findByText("owner answer")).toBeTruthy();
  });

  it("reads both messages of a captured simple turn", async () => {
    useSidePanelStore.setState({
      tabs: [
        {
          kind: "simple-turn",
          id: "simple",
          title: "turn",
          messageId: "answer",
          promptMessageId: "prompt",
          answerMessageId: "answer",
          conversationId: "owner",
        },
      ],
    });
    render(<SidePanelSurfaceBody tabId="simple" />);
    expect(await screen.findByText("owner question")).toBeTruthy();
    expect(await screen.findByText("owner answer")).toBeTruthy();
  });

  it("keeps a run float's approval strip in the same owner scope", async () => {
    useSidePanelStore.setState({
      tabs: [
        {
          kind: "run",
          id: "run",
          title: "worker",
          messageId: "answer",
          runId: "r1",
          conversationId: "owner",
        },
      ],
    });
    render(<SidePanelSurfaceBody tabId="run" showApprovals />);
    expect(await screen.findByText("run:owner")).toBeTruthy();
    expect(await screen.findByText("approval:owner")).toBeTruthy();
    expect(pending).toHaveBeenLastCalledWith("owner");
  });
});
