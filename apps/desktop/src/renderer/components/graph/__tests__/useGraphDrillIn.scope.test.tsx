// @vitest-environment jsdom
import { INPUT_ID } from "@/components/graph/constants";
import { useGraphDrillIn } from "@/components/graph/useGraphDrillIn";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import { useSidePanelStore } from "@/stores/sidePanel";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("navigates the task owner's prompt even when a different chat has focus", () => {
  useConversationStore.setState({
    currentConversationId: "other",
    byId: {
      owner: {
        ...EMPTY_RUNTIME,
        messages: [
          {
            id: "prompt",
            role: "user",
            content: "question",
            createdAt: "2026-12-07T00:00:00Z",
            executionId: null,
            isStreaming: false,
          },
          {
            id: "answer",
            role: "assistant",
            content: "answer",
            createdAt: "2026-12-07T00:00:00Z",
            executionId: null,
            isStreaming: false,
          },
        ],
      },
    },
  });
  const focus = vi
    .spyOn(useConversationStore.getState(), "focusMessage")
    .mockImplementation(() => {});
  const { result } = renderHook(
    () => useGraphDrillIn(null, { interactive: false, messageId: "answer" }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ChatPaneProvider id="owner">{children}</ChatPaneProvider>
      ),
    },
  );
  act(() => result.current.activateNode(INPUT_ID));
  expect(focus).toHaveBeenCalledWith("prompt", "owner");
});

it("passes an explicit empty owner through the actual run entry point", () => {
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useSidePanelStore.setState({ tabs: [] });
  const { result } = renderHook(
    () =>
      useGraphDrillIn(null, { interactive: false, messageId: "not-loaded" }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ChatPaneProvider id={null}>{children}</ChatPaneProvider>
      ),
    },
  );
  act(() => result.current.showRunDetailHere("worker"));
  expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
    conversationId: null,
    messageId: "not-loaded",
    runId: "worker",
  });
});
