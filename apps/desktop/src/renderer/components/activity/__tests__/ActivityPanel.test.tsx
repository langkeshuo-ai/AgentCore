import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { queryClient } from "@/lib/queryClient";
import { workspaceKeys } from "@/lib/queryKeys";
import { RECONNECTING_BANNER } from "@/services/turns/helpers";
import { type Message, useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import { type ExecutionPlan, useExecutionStore } from "@/stores/execution";
import { useRunStopPendingStore } from "@/stores/runStopPending";
import { useServerHealthStore } from "@/stores/serverHealth";
import { useSidePanelStore } from "@/stores/sidePanel";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @vitest-environment jsdom
import { ActivityPanel } from "../ActivityPanel";

const plan: ExecutionPlan = {
  id: "exec-owner",
  planType: "multi_agent",
  taskSummary: "检查面板",
  agents: [
    { id: "a", role: "工程师" },
    { id: "b", role: "工程师" },
  ],
  runs: [
    { id: "a", agentId: "a", task: "查看文件", dependsOn: [] },
    { id: "b", agentId: "b", task: "核查统计", dependsOn: ["a"] },
  ],
};
const msg: Message = {
  id: "bubble",
  serverMessageId: "server-turn",
  role: "assistant",
  content: "",
  createdAt: "2026-12-09T00:00:00Z",
  executionId: "exec-owner",
  isStreaming: false,
};
function show(owner: string | null = "owner") {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ChatPaneProvider id={owner}>
          <ActivityPanel />
        </ChatPaneProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(workspaceKeys.list, []);
  useConversationStore.setState({
    currentConversationId: "other",
    byId: {
      owner: { ...EMPTY_RUNTIME, messages: [{ ...msg }] },
      other: {
        ...EMPTY_RUNTIME,
        messages: [
          {
            ...msg,
            id: "other",
            serverMessageId: "other-turn",
            content: "不可泄漏",
          },
        ],
      },
    },
  });
  useExecutionStore.setState({ byId: {} });
  useExecutionStore.getState().startExecution(plan, "server-turn");
  useSidePanelStore.setState({
    tabs: [],
    floats: [],
    activitySection: "orchestration",
    activityConversationId: undefined,
  });
  useRunStopPendingStore.getState().reset();
  useServerHealthStore.setState({ status: "online" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("ActivityPanel observed behavior", () => {
  it("shows stats with an explicit missing context state", () => {
    useSidePanelStore.setState({ activitySection: "context" });
    show();
    expect(screen.getByText("上下文未回传")).toBeTruthy();
    expect(screen.getByText("Token 用量未回传")).toBeTruthy();
  });

  it("shows a worker's later consult receipt in stats without leaking another conversation", () => {
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    useExecutionStore.getState().recordFrame(
      {
        t: 2,
        kind: "tool_use_start",
        runId: "a",
        toolCallId: "consult-worker",
        toolName: "consult",
        arguments: { name: "worker-source" },
      },
      "server-turn",
    );
    useExecutionStore.getState().recordFrame(
      {
        t: 3,
        kind: "tool_use_end",
        toolCallId: "consult-worker",
        result: "worker received consultation",
        display: null,
        status: "success",
      },
      "server-turn",
    );
    useSidePanelStore.setState({ activitySection: "context" });
    show();
    expect(screen.getByText("已回传工具步骤：1")).toBeTruthy();
    expect(
      screen.getByText(/统一 consult：1 次，Skill\/规则\/记忆归属未标注/),
    ).toBeTruthy();
    expect(screen.queryByText("不可泄漏")).toBeNull();
  });

  it("routes statistics without converting empty process telemetry into zero", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: { ...state.byId.owner, messages: [{ ...msg, process: [] }] },
      },
    }));
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(screen.getByText("已回传工具步骤：未回传")).toBeTruthy();
    expect(screen.getAllByText(/用量未回传（Run 明细）/)).toHaveLength(2);
  });
  it("keeps the last received run state separate from disconnected synchronization", () => {
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    show();
    act(() => useServerHealthStore.setState({ status: "offline" }));
    expect(
      screen.getByRole("button", { name: /查看文件.*执行中/ }),
    ).toBeTruthy();
    expect(screen.getByText("连接中断，等待同步")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /Run 状态分布：执行中 1，等待 1；共 2 项/,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("失败")).toBeNull();
    act(() => {
      useServerHealthStore.setState({ status: "online" });
      useConversationStore.setState((state) => ({
        byId: {
          ...state.byId,
          owner: { ...state.byId.owner, error: RECONNECTING_BANNER },
        },
      }));
    });
    expect(screen.getByText("正在重连，等待同步")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /查看文件.*执行中/ }),
    ).toBeTruthy();
  });

  it("shows received per-run wait facts without guessing dependency or FIFO reasons", () => {
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    useExecutionStore.getState().recordFrame(
      {
        t: 2,
        kind: "run_phase",
        runId: "a",
        agentId: "a",
        phase: "waiting_children",
      },
      "server-turn",
    );
    show();
    const run = screen.getByRole("button", {
      name: /查看文件.*等待子团队.*执行中/,
    });
    expect(run.title).toContain("工程师 · 查看文件 · 执行中 · 等待子团队");
    run.focus();
    expect(document.activeElement).toBe(run);
    expect(
      screen.getByRole("button", { name: /核查统计.*等待原因未回传/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/等待依赖|第\d+位/)).toBeNull();
    act(() =>
      useExecutionStore.getState().recordFrame(
        {
          t: 3,
          kind: "escalation_required",
          escalationId: "esc-a",
          runId: "a",
          agentId: "a",
          question: "需要确认方案",
          assumption: "等待答复",
          escalationKind: "wait",
          awaiting: "ceo",
        },
        "server-turn",
      ),
    );
    expect(
      screen.getByRole("button", {
        name: /查看文件.*等待主管决策：需要确认方案.*执行中/,
      }),
    ).toBeTruthy();
    expect(screen.getByText("有升级记录，处理状态请看详情")).toBeTruthy();
  });

  it("breathes only for a receiving live-tail run and stays static for replay, sync gaps and pending stop", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [{ ...msg, isStreaming: true }],
        },
      },
    }));
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    show();
    const mark = () =>
      screen
        .getByRole("button", { name: /查看文件/ })
        .querySelector("[aria-hidden]")?.className;
    expect(mark()).toContain("motion-safe:animate-pulse");
    expect(mark()).toContain("[animation-duration:2.4s]");
    expect(mark()).toContain("motion-reduce:animate-none");
    expect(
      screen
        .getByRole("button", { name: /核查统计/ })
        .querySelector("[aria-hidden]")?.className,
    ).not.toContain("animate-pulse");
    act(() => useServerHealthStore.setState({ status: "offline" }));
    expect(mark()).not.toContain("animate-pulse");
    act(() => useServerHealthStore.setState({ status: "checking" }));
    expect(mark()).not.toContain("animate-pulse");
    act(() => useServerHealthStore.setState({ status: "online" }));
    expect(mark()).toContain("motion-safe:animate-pulse");
    act(() =>
      useConversationStore.setState((state) => ({
        byId: {
          ...state.byId,
          other: { ...state.byId.other, error: RECONNECTING_BANNER },
        },
      })),
    );
    expect(mark()).toContain("motion-safe:animate-pulse");
    act(() =>
      useConversationStore.setState((state) => ({
        byId: {
          ...state.byId,
          owner: { ...state.byId.owner, error: RECONNECTING_BANNER },
        },
      })),
    );
    expect(mark()).not.toContain("animate-pulse");
    act(() =>
      useConversationStore.setState((state) => ({
        byId: { ...state.byId, owner: { ...state.byId.owner, error: null } },
      })),
    );
    act(() => useExecutionStore.getState().setPlayhead(1, "server-turn"));
    expect(screen.getByText("历史回放，非实时状态")).toBeTruthy();
    expect(mark()).not.toContain("animate-pulse");
    act(() => useExecutionStore.getState().goLive("server-turn"));
    expect(mark()).toContain("motion-safe:animate-pulse");
    act(() => useRunStopPendingStore.getState().markPending("exec-owner", "a"));
    expect(
      screen.getByRole("button", { name: /查看文件.*停止请求中/ }),
    ).toBeTruthy();
    expect(mark()).not.toContain("animate-pulse");
    act(() => useRunStopPendingStore.getState().reset());
    act(() =>
      useConversationStore.setState((state) => ({
        byId: {
          ...state.byId,
          owner: { ...state.byId.owner, messages: [{ ...msg }] },
        },
      })),
    );
    expect(screen.getByText("实时状态未确认，仅展示已回传状态")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /查看文件.*执行中/ }),
    ).toBeTruthy();
    expect(mark()).not.toContain("animate-pulse");
    act(() =>
      useConversationStore.setState((state) => ({
        byId: {
          ...state.byId,
          owner: {
            ...state.byId.owner,
            messages: [{ ...msg, isStreaming: true }],
          },
        },
      })),
    );
    act(() =>
      useExecutionStore.getState().recordFrame(
        {
          t: 2,
          kind: "run_completed",
          runId: "a",
          agentId: "a",
          outputSummary: "ok",
          durationMs: 1,
        },
        "server-turn",
      ),
    );
    expect(
      screen.getByRole("button", { name: /查看文件.*已完成/ }),
    ).toBeTruthy();
    expect(mark()).not.toContain("animate-pulse");
  });

  it("uses the matching run's received tool wait without leaking it into replay", () => {
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    useExecutionStore.getState().setWorkerToolPhase(
      {
        tool_call_id: "tool-a",
        run_id: "a",
        tool_name: "git",
        phase: "git_queued",
      },
      "server-turn",
    );
    show();
    expect(
      screen.getByRole("button", {
        name: /查看文件.*工具 git · Waiting for repo/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /核查统计.*等待原因未回传/ }),
    ).toBeTruthy();
    act(() => useExecutionStore.getState().setPlayhead(1, "server-turn"));
    expect(screen.queryByText("工具 git · Waiting for repo")).toBeNull();
    expect(
      screen.getByRole("button", { name: /查看文件.*等待原因未回传/ }),
    ).toBeTruthy();
  });

  it("opens A then B then A with the owning conversation and exact run identity", () => {
    show();
    for (const task of ["查看文件", "核查统计", "查看文件"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(task) }));
      const tab = useSidePanelStore.getState().tabs.at(-1);
      expect(tab?.kind).toBe("run");
      expect(
        tab && "conversationId" in tab ? tab.conversationId : undefined,
      ).toBe("owner");
      const active = useSidePanelStore
        .getState()
        .tabs.find((t) => t.id === useSidePanelStore.getState().activeTabId);
      expect(
        active?.kind === "run" ? [active.messageId, active.runId] : null,
      ).toEqual(["server-turn", task === "查看文件" ? "a" : "b"]);
    }
  });
  it("never borrows another focused conversation for an explicitly empty pane", () => {
    show(null);
    expect(screen.queryByRole("button", { name: /查看文件/ })).toBeNull();
    expect(screen.queryByText("不可泄漏")).toBeNull();
  });
  it("uses settled message usage once instead of adding worker or accrued snapshots", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [
            {
              ...msg,
              usage: {
                input: 100,
                output: 40,
                reasoning: 0,
                cache_hit: 0,
                cache_miss: 100,
              },
              accruedUsage: {
                input: 80,
                output: 20,
                reasoning: 0,
                cache_hit: 0,
                cache_miss: 80,
              },
            },
          ],
        },
      },
    }));
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_spend",
        runId: "a",
        agentId: "a",
        role: "member",
        model: "fixture",
        usage: {
          input: 30,
          output: 10,
          reasoning: 0,
          cache_hit: 0,
          cache_miss: 30,
        },
        cost: { input: 0, output: 0, cached: 0, total: 0, currency: "CNY" },
      },
      "server-turn",
    );
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(screen.getAllByText("100").length).toBeGreaterThan(0);
    expect(screen.getAllByText("40").length).toBeGreaterThan(0);
    expect(screen.queryByText("180")).toBeNull();
  });
  it("labels live captain usage as a partial receipt rather than a complete team total", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [
            {
              ...msg,
              isStreaming: true,
              accruedUsage: {
                input: 80,
                output: 20,
                reasoning: 0,
                cache_hit: 0,
                cache_miss: 80,
              },
            },
          ],
        },
      },
    }));
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(screen.getByText(/主管已回传用量，非团队合计/)).toBeTruthy();
    expect(screen.getAllByText("80").length).toBeGreaterThan(0);
  });

  it("counts the same tool-call id independently for the captain and each run", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [
            {
              ...msg,
              process: [
                {
                  kind: "tool",
                  id: "shared-id",
                  tool_name: "consult_skill",
                  arguments: {},
                  result: "ok",
                  status: "success",
                },
              ],
            },
          ],
        },
      },
    }));
    for (const runId of ["a", "b"]) {
      useExecutionStore.getState().recordFrame(
        {
          t: 1,
          kind: "run_started",
          runId,
          agentId: runId,
          runKind: "agent",
          parentRunId: null,
        },
        "server-turn",
      );
      useExecutionStore.getState().recordFrame(
        {
          t: 2,
          kind: "tool_use_start",
          runId,
          toolCallId: "shared-id",
          toolName: "mcp_fixture",
          arguments: {},
        },
        "server-turn",
      );
    }
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(screen.getByText("已回传工具步骤：3")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：1")).toBeTruthy();
    expect(screen.getByText(/MCP 工具名调用：2/)).toBeTruthy();
  });

  it("does not infer zero Skill calls from a unified consult with unknown attribution", () => {
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [
            {
              ...msg,
              process: [
                {
                  kind: "tool",
                  id: "consult-1",
                  tool_name: "consult",
                  arguments: { name: "fixture" },
                  result: "ok",
                  status: "success",
                },
              ],
            },
          ],
        },
      },
    }));
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(
      screen.getByText(/统一 consult：1 次，Skill\/规则\/记忆归属未标注/),
    ).toBeTruthy();
    expect(screen.queryByText("明确 Skill 调用：0")).toBeNull();
  });

  it("keeps stop-request status visible through disconnect without finalizing the run", () => {
    useExecutionStore.getState().recordFrame(
      {
        t: 1,
        kind: "run_started",
        runId: "a",
        agentId: "a",
        runKind: "agent",
        parentRunId: null,
      },
      "server-turn",
    );
    show();
    act(() => useRunStopPendingStore.getState().markPending("exec-owner", "a"));
    act(() => useServerHealthStore.setState({ status: "offline" }));
    expect(
      screen.getByRole("button", { name: /查看文件.*停止请求中/ }),
    ).toBeTruthy();
    expect(screen.getByText("连接中断，等待同步")).toBeTruthy();
    expect(screen.queryByText("已停止")).toBeNull();
    act(() => useServerHealthStore.setState({ status: "online" }));
    expect(
      screen.getByRole("button", { name: /查看文件.*停止请求中/ }),
    ).toBeTruthy();
    expect(screen.queryByText("已停止")).toBeNull();
  });

  it("merges orchestration into the activity section with one empty state", () => {
    useExecutionStore.setState({ byId: {} });
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: { ...state.byId.owner, messages: [] },
      },
    }));
    useSidePanelStore.setState({ activitySection: "activity" });
    show();
    expect(screen.getAllByText("此会话还没有已记录的编排活动。")).toHaveLength(
      1,
    );
  });

  it("shows single-agent turn charts when no execution runs are projected", () => {
    useExecutionStore.setState({ byId: {} });
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [
            {
              ...msg,
              outcome: "ok",
              durationMs: 45000,
              ttftMs: 5000,
              generationMs: 10000,
              process: [
                {
                  kind: "tool",
                  id: "tool-1",
                  tool_name: "read_file",
                  arguments: {},
                  result: "ok",
                  status: "success",
                },
                {
                  kind: "tool",
                  id: "tool-2",
                  tool_name: "run_command",
                  arguments: {},
                  result: "failed",
                  status: "error",
                },
              ],
              usage: {
                input: 100,
                output: 20,
                reasoning: 0,
                cache_hit: 0,
                cache_miss: 100,
              },
            },
          ],
        },
      },
    }));
    useSidePanelStore.setState({ activitySection: "activity" });
    show();
    expect(screen.getByText("单代理回合")).toBeTruthy();
    expect(screen.getByText("本回合为单代理，无委派 Run。")).toBeTruthy();
    expect(screen.getByText("完成")).toBeTruthy();
    expect(screen.getByText("45s")).toBeTruthy();
    expect(screen.getByText("120")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /输入 token 构成：缓存未命中 100；共 100/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /输出 token 构成：输出 20；共 20/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /时延分段：首字 5s，生成 10s，其他 30s；共 45s/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /工具活动：成功 1，失败 1；共 2 项/,
      }),
    ).toBeTruthy();
  });

  it("shows the merged orchestration subheading inside activity", () => {
    useSidePanelStore.setState({ activitySection: "orchestration" });
    show();
    expect(screen.getByText("编排队列")).toBeTruthy();
    expect(screen.getByRole("button", { name: /查看文件/ })).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /编排队列状态分布：/ }),
    ).toBeTruthy();
  });

  it("shows the stats destination with session and context summaries", () => {
    useSidePanelStore.setState({ activitySection: "stats" });
    show();
    expect(screen.getByText("会话")).toBeTruthy();
    expect(screen.getByText("上下文")).toBeTruthy();
    expect(screen.getByText("上下文未回传")).toBeTruthy();
    expect(screen.getByText("Token 用量未回传")).toBeTruthy();
  });

  it("shows a pending stop without declaring the worker stopped", () => {
    show();
    act(() => useRunStopPendingStore.getState().markPending("exec-owner", "a"));
    expect(
      screen.getByRole("button", { name: /查看文件.*停止请求中/ }),
    ).toBeTruthy();
    expect(screen.queryByText("已停止")).toBeNull();
  });

  it("keeps only the current turn's batches open and folds older batches", () => {
    const oldPlan: ExecutionPlan = {
      ...plan,
      id: "exec-old",
      taskSummary: "旧回合",
    };
    const olderMsg: Message = {
      ...msg,
      id: "old-bubble",
      serverMessageId: "old-turn",
      executionId: "exec-old",
      status: "complete",
      outcome: "ok",
    };
    const latestMsg: Message = {
      ...msg,
      id: "latest-bubble",
      serverMessageId: "latest-turn",
      executionId: null,
    };
    useConversationStore.setState((state) => ({
      byId: {
        ...state.byId,
        owner: {
          ...state.byId.owner,
          messages: [olderMsg, latestMsg],
        },
      },
    }));
    useExecutionStore.setState({ byId: {} });
    useExecutionStore.getState().startExecution(oldPlan, "old-turn");
    let frameT = 1;
    for (const runId of ["a", "b"]) {
      useExecutionStore.getState().recordFrame(
        {
          t: frameT++,
          kind: "run_started",
          runId,
          agentId: runId,
          runKind: "agent",
          parentRunId: null,
        },
        "old-turn",
      );
      useExecutionStore.getState().recordFrame(
        {
          t: frameT++,
          kind: "run_completed",
          runId,
          agentId: runId,
          outputSummary: "ok",
          durationMs: 1,
        },
        "old-turn",
      );
    }
    useSidePanelStore.setState({ activitySection: "activity" });
    show();
    expect(screen.getByText("单代理回合")).toBeTruthy();
    expect(screen.queryByText("编排队列")).toBeNull();
    const history = screen.getByText(/历史编排队列（1 个回合）/);
    expect(
      (history.closest("details") as HTMLDetailsElement | null)?.open,
    ).toBe(false);
    expect(screen.queryByText("实时状态未确认，仅展示已回传状态")).toBeNull();
  });
});
