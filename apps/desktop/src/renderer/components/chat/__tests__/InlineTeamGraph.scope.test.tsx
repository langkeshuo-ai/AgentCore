// @vitest-environment jsdom
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { useConversationStore } from "@/stores/conversation";
import { type ExecutionPlan, useExecutionStore } from "@/stores/execution";
import { useSidePanelStore } from "@/stores/sidePanel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineTeamGraph } from "../InlineTeamGraph";

// Only the canvas renderer is replaced: gate, execution projection, click handler
// and side-panel facade remain production code.
vi.mock("@/components/graph/GraphView", () => ({
  GraphView: ({ onNodeSelect }: { onNodeSelect: (id: string) => void }) => (
    <button type="button" onClick={() => onNodeSelect("run-worker")}>
      worker node
    </button>
  ),
}));
vi.mock("@/components/chat/StatusStrip", () => ({ StatusStrip: () => null }));

const plan: ExecutionPlan = {
  id: "exec-scope",
  planType: "multi_agent",
  taskSummary: "owner task",
  agents: [{ id: "worker", role: "研究员" }],
  runs: [
    { id: "run-worker", agentId: "worker", task: "research", dependsOn: [] },
  ],
};

beforeEach(() => {
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useSidePanelStore.setState({
    tabs: [],
    floats: [],
    activeTabId: "workspace",
    open: true,
  });
  useExecutionStore.setState({ byId: {} });
  useExecutionStore.getState().startExecution(plan, "unloaded");
  useExecutionStore.getState().recordFrame(
    {
      t: 1,
      kind: "run_started",
      runId: "run-worker",
      agentId: "worker",
      parentRunId: null,
      runKind: "agent",
      continuesRunId: null,
    },
    "unloaded",
  );
});
afterEach(cleanup);

describe("InlineTeamGraph click owner", () => {
  it.each(["task-owner", null])(
    "retains explicit pane %s for an unloaded message",
    (owner) => {
      render(
        <MemoryRouter>
          <ChatPaneProvider id={owner}>
            <InlineTeamGraph messageId="unloaded" executionId={plan.id} />
          </ChatPaneProvider>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("button", { name: "worker node" }));
      expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
        kind: "run",
        messageId: "unloaded",
        runId: "run-worker",
        conversationId: owner,
      });
    },
  );
});
