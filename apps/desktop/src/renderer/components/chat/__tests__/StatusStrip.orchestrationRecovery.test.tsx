// @vitest-environment jsdom
/**
 * Orchestration-failure recovery on the team strip:
 * - failed / partial team graph → recovery bar (重试本轮 / 新开一轮继续)
 * - rebuilt from journal hydrate (refresh / reopen)
 * - only the latest turn offers recovery (regenerate truncates after its user msg)
 * - named recovery (configure) suppresses the bar — no duplicate primary action
 */
import { TooltipProvider } from "@/components/ui/tooltip";
import { conversationKeys } from "@/lib/queryKeys";
import { continueTurn, runRegenerate } from "@/services/turns";
import { useConversationStore } from "@/stores/conversation";
import {
  type ExecutionPlan,
  ExecutionScopeContext,
  execRuntime,
  projectRuntime,
  useExecutionStore,
} from "@/stores/execution";
import { useOrchestrationRecoveryStore } from "@/stores/orchestrationRecovery";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusStrip } from "../StatusStrip";

vi.mock("@/services/turns", () => ({
  runRegenerate: vi.fn(),
  continueTurn: vi.fn(),
}));

const CID = "conv-orch-recovery";
const MID = "msg-orch-recovery";
const USER_ID = "u-orch-recovery";

const plan: ExecutionPlan = {
  id: "exec-orch-recovery",
  planType: "multi_agent",
  taskSummary: "并行调研",
  agents: [
    { id: "w1", role: "研究员" },
    { id: "ceo", role: "CEO 汇总" },
  ],
  runs: [
    { id: "r1", agentId: "w1", task: "调研", dependsOn: [] },
    { id: "r-ceo", agentId: "ceo", task: "汇总", dependsOn: ["r1"] },
  ],
};

function journalEvents(overrides: { productLanded?: boolean } = {}) {
  return [
    {
      type: "run_plan",
      timestamp: "2026-01-01T00:00:00Z",
      payload: {
        execution_id: plan.id,
        plan_type: "multi_agent",
        task_summary: plan.taskSummary,
        agents: plan.agents,
        runs: [
          { id: "r1", agent_id: "w1", task: "调研", depends_on: [] },
          { id: "r-ceo", agent_id: "ceo", task: "汇总", depends_on: ["r1"] },
        ],
      },
    },
    {
      type: "run_started",
      timestamp: "2026-01-01T00:00:01Z",
      payload: {
        agent_id: "w1",
        run_id: "r1",
        parent_run_id: null,
        kind: "agent",
      },
    },
    {
      type: "run_failed",
      timestamp: "2026-01-01T00:00:02Z",
      payload: {
        run_id: "r1",
        agent_id: "w1",
        error: "工具超时：web_search",
        failure_kind: "call",
        ...(overrides.productLanded ? { product_landed: true } : {}),
      },
    },
  ];
}

function seedFailedTurn(
  opts: {
    productLanded?: boolean;
    outcome?: "ok" | "partial" | "paused" | "error" | null;
  } = {},
) {
  const conv = useConversationStore.getState();
  conv.switchConversation(CID);
  conv.addMessage({
    id: USER_ID,
    role: "user",
    content: "调研一下",
    createdAt: "",
    executionId: null,
    isStreaming: false,
  });
  const assistantId = conv.createAssistantMessage(CID);
  conv.setServerMessageIdOnLastMessage(MID, CID);
  conv.updateMessage(
    assistantId,
    {
      content: opts.productLanded ? "已交付部分结果" : "",
      isStreaming: false,
      finishReason: "error",
      outcome: opts.outcome ?? (opts.productLanded ? "partial" : "error"),
    },
    CID,
  );
  conv.setGenerating(false, CID);
  useExecutionStore.getState().hydrateFromJournal(MID, {
    finishReason: "error",
    events: journalEvents({ productLanded: opts.productLanded }) as never,
  });
  return assistantId;
}

function renderStrip() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(conversationKeys.grouped, {
    folders: [],
    conversations: [],
  });
  const rt = execRuntime(useExecutionStore.getState(), MID);
  const execution = projectRuntime(rt);
  if (!execution) throw new Error("expected hydrated execution");
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ExecutionScopeContext.Provider value={MID}>
          <StatusStrip
            execution={execution}
            expanded
            onToggle={() => {}}
            onMaximize={() => {}}
          />
        </ExecutionScopeContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(runRegenerate).mockReset().mockResolvedValue(undefined);
  vi.mocked(continueTurn).mockReset().mockResolvedValue(undefined);
  useConversationStore.setState({ currentConversationId: null, byId: {} });
  useExecutionStore.setState({ byId: {} });
  useOrchestrationRecoveryStore.setState({ byKey: {} });
});

afterEach(() => {
  cleanup();
});

describe("StatusStrip · orchestration failure recovery", () => {
  it("failed team graph rebuilt from journal shows recovery actions", async () => {
    seedFailedTurn();
    renderStrip();

    expect(screen.getByTestId("status-strip-failed")).toBeTruthy();
    expect(screen.getByTestId("orchestration-recovery-bar")).toBeTruthy();
    expect(
      screen.getByText("编排失败，可重试本轮或新开一轮继续。"),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("orchestration-recovery-retry"));
    await waitFor(() => {
      expect(runRegenerate).toHaveBeenCalledWith(USER_ID);
    });

    fireEvent.click(screen.getByTestId("orchestration-recovery-continue"));
    await waitFor(() => {
      expect(continueTurn).toHaveBeenCalledWith(CID);
    });
  });

  it("partial team graph shows recovery bar on the partial strip", () => {
    seedFailedTurn({ productLanded: true });
    renderStrip();

    expect(screen.getByTestId("status-strip-partial")).toBeTruthy();
    expect(screen.getByTestId("orchestration-recovery-bar")).toBeTruthy();
    expect(
      screen.getByText("部分完成，可重试本轮或新开一轮继续。"),
    ).toBeTruthy();
  });

  it("hides recovery once the failed turn is no longer the latest message", () => {
    seedFailedTurn();
    useConversationStore.getState().addMessage(
      {
        id: "u-later",
        role: "user",
        content: "继续新话题",
        createdAt: "",
        executionId: null,
        isStreaming: false,
      },
      CID,
    );
    renderStrip();

    expect(screen.getByTestId("status-strip-failed")).toBeTruthy();
    expect(screen.queryByTestId("orchestration-recovery-bar")).toBeNull();
  });

  it("does not duplicate the composer configure CTA", () => {
    const assistantId = seedFailedTurn();
    useConversationStore.getState().updateMessage(
      assistantId,
      {
        error: {
          code: "QUOTA_EXCEEDED",
          message: "本月平台额度已用完。",
        },
      },
      CID,
    );
    renderStrip();

    expect(screen.getByTestId("status-strip-failed")).toBeTruthy();
    expect(screen.queryByTestId("orchestration-recovery-bar")).toBeNull();
  });
});
