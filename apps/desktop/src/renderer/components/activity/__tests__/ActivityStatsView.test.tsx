// @vitest-environment jsdom
import { type Message, useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import { type RunFrame, useExecutionStore } from "@/stores/execution";
import type { ProcessStep, UsageBreakdown } from "@/types/events";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityStatsView } from "../ActivityStatsView";
import { type ActivityTurn, activityTurns } from "../activityProjection";

const mockState = vi.hoisted(() => ({ catalog: undefined as unknown }));

vi.mock("@/hooks/useModels", () => ({
  useModels: () => ({ data: mockState.catalog }),
}));
vi.mock("@/hooks/useLlmModelProfiles", () => ({
  useLlmModelProfiles: () => ({ data: undefined }),
}));
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [],
  getConversations: () => [],
}));

const message: Message = {
  id: "turn",
  role: "assistant",
  content: "",
  createdAt: "2026-12-09T00:00:00Z",
  executionId: "exec",
  isStreaming: false,
};
const usage = (input: number, output: number): UsageBreakdown => ({
  input,
  output,
  reasoning: 0,
  cache_hit: 0,
  cache_miss: input,
});
const usageWithCache = (
  input: number,
  output: number,
  cache_hit: number,
  cache_miss: number,
): UsageBreakdown => ({
  input,
  output,
  reasoning: 0,
  cache_hit,
  cache_miss,
});
const tool = (
  id: string,
  tool_name: string,
  status: "running" | "success" | "error" | "redirect" = "success",
): Extract<ProcessStep, { kind: "tool" }> => ({
  kind: "tool",
  id,
  tool_name,
  arguments: {},
  result: status === "running" ? null : "receipt",
  status,
});
function frame(value: RunFrame) {
  useExecutionStore.getState().recordFrame(value, "turn");
}
function turn(patch: Partial<Message> = {}): ActivityTurn {
  return activityTurns(
    [{ ...message, ...patch }],
    useExecutionStore.getState().byId,
  )[0];
}

beforeEach(() => {
  mockState.catalog = undefined;
  useConversationStore.setState({ currentConversationId: null, byId: {} });
  useExecutionStore.setState({ byId: {} });
  useExecutionStore.getState().startExecution(
    {
      id: "exec",
      planType: "multi_agent",
      taskSummary: "统计回执",
      agents: [
        { id: "a", role: "工程师 A" },
        { id: "b", role: "工程师 B" },
      ],
      runs: [
        { id: "a", agentId: "a", task: "核查", dependsOn: [] },
        { id: "b", agentId: "b", task: "复核", dependsOn: [] },
      ],
    },
    "turn",
  );
});
afterEach(cleanup);

describe("ActivityStatsView receipt evidence", () => {
  it("baseline: replaces captain accrual with the settled receipt without adding Run usage", () => {
    frame({
      t: 1,
      kind: "run_spend",
      runId: "a",
      agentId: "a",
      role: "member",
      model: "fixture",
      usage: usage(30, 10),
      cost: { input: 0, output: 0, cached: 0, total: 0, currency: "CNY" },
    });
    const { rerender } = render(
      <ActivityStatsView
        turns={[turn({ isStreaming: true, accruedUsage: usage(80, 20) })]}
      />,
    );
    expect(screen.getByText(/主管已回传用量，非团队合计/)).toBeTruthy();
    expect(screen.getAllByText("80").length).toBeGreaterThan(0);
    rerender(
      <ActivityStatsView
        turns={[turn({ accruedUsage: usage(80, 20), usage: usage(100, 40) })]}
      />,
    );
    expect(
      screen.getByText(/回合回执合计，不与 Run 明细重复相加/),
    ).toBeTruthy();
    expect(screen.getAllByText("100").length).toBeGreaterThan(0);
    expect(screen.getAllByText("40").length).toBeGreaterThan(0);
    expect(screen.queryByText("80")).toBeNull();
    expect(screen.queryByText("180")).toBeNull();
    expect(screen.getByText(/工程师 A：40 token（Run 明细）/)).toBeTruthy();
  });

  it("shows token breakdown, timing, context summary and per-tool counts", () => {
    render(
      <ActivityStatsView
        turns={[
          turn({
            usage: usage(120, 30),
            durationMs: 45_000,
            generationMs: 2_000,
            ttftMs: 1_800,
            rounds: 3,
            captainContext: [
              {
                channel: "task",
                heading: "任务",
                body: "检查文件",
                chars: 42,
                truncated: false,
                source_role: "主管",
                source_run_id: "",
                fidelity: "pass_through",
                files: [],
              },
            ],
            process: [
              tool("read", "read_file", "success"),
              tool("read-2", "read_file", "error"),
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText("45s")).toBeTruthy();
    expect(screen.getByText("1.8s")).toBeTruthy();
    expect(screen.getByText("15.0 tokens/s")).toBeTruthy();
    expect(screen.getByText("上下文块：1 · 字符：42 · 截断：0")).toBeTruthy();
    expect(screen.getByText("上下文块构成")).toBeTruthy();
    expect(screen.getByText("任务")).toBeTruthy();
    expect(screen.getByText(/42 字 · 100.0%/)).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /上下文块构成：任务 42 字；共 42 字/,
      }),
    ).toBeTruthy();
    expect(screen.getByText("read_file：2 次，成功 1")).toBeTruthy();
    expect(screen.getByText("已回传工具失败步骤：1")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /输入缓存：命中 0，未命中 120/ }),
    ).toBeTruthy();
  });

  it("baseline: deduplicates a call per actor without merging captain and worker IDs", () => {
    for (const runId of ["a", "b"]) {
      frame({
        t: 1,
        kind: "run_started",
        runId,
        agentId: runId,
        runKind: "agent",
        parentRunId: null,
      });
      for (let n = 0; n < 2; n++) {
        frame({
          t: 2 + n,
          kind: "tool_use_start",
          runId,
          toolCallId: "shared",
          toolName: "mcp_fixture",
          arguments: {},
        });
      }
    }
    render(
      <ActivityStatsView
        turns={[
          turn({
            process: [
              tool("shared", "consult_skill"),
              tool("shared", "consult_skill"),
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText("已回传工具步骤：3")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：1")).toBeTruthy();
    expect(screen.getByText(/MCP 工具名调用：2/)).toBeTruthy();
  });

  it("baseline: does not classify unified consult as a Skill even with system origin", () => {
    render(
      <ActivityStatsView
        turns={[
          turn({
            process: [
              {
                ...tool("consult", "consult"),
                display: { name: "fixture", origin: "system" },
              },
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText("明确 Skill 调用：归属未知")).toBeTruthy();
    expect(
      screen.getByText(/统一 consult：1 次，Skill\/规则\/记忆归属未标注/),
    ).toBeTruthy();
    expect(screen.queryByText("明确 Skill 调用：0")).toBeNull();
  });

  it("baseline: distinguishes missing usage and process from an authoritative zero receipt", () => {
    const { rerender } = render(<ActivityStatsView turns={[turn()]} />);
    expect(screen.getByText("Token 用量未回传")).toBeTruthy();
    expect(screen.getByText("已回传工具步骤：未回传")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：未回传")).toBeTruthy();
    rerender(<ActivityStatsView turns={[turn({ usage: usage(0, 0) })]} />);
    expect(screen.getAllByText("0")).toHaveLength(6);
    expect(screen.queryByText("Token 用量未回传")).toBeNull();
  });

  it("baseline: exposes incomplete history and never borrows an older turn's telemetry", () => {
    render(
      <ActivityStatsView
        turns={[
          turn({
            usage: usage(999, 777),
            process: [tool("old", "consult_skill")],
          }),
          { ...turn(), messageId: "latest", historyComplete: false },
        ]}
      />,
    );
    expect(
      screen.getByText(/历史过程记录不完整，计数仅代表已回传部分/),
    ).toBeTruthy();
    expect(screen.getByText("Token 用量未回传")).toBeTruthy();
    expect(screen.queryByText("999")).toBeNull();
    expect(screen.queryByText("明确 Skill 调用：1")).toBeNull();
  });

  it("baseline: keeps the empty-state text accessible", () => {
    render(<ActivityStatsView turns={[]} />);
    expect(screen.getByText("此会话还没有已记录的编排活动。")).toBeTruthy();
  });

  it("does not turn partial or empty captain telemetry into zero team-wide tool or capability usage", () => {
    const { rerender } = render(
      <ActivityStatsView
        turns={[{ ...turn({ process: [] }), historyComplete: false }]}
      />,
    );
    expect(screen.getByText("已回传工具步骤：未回传")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：未回传")).toBeTruthy();
    expect(screen.getByText(/MCP 工具名调用：未回传/)).toBeTruthy();
    rerender(<ActivityStatsView turns={[turn({ process: [] })]} />);
    expect(screen.getByText("已回传工具步骤：未回传")).toBeTruthy();
    expect(
      screen.getByText(/工具计数仅含已回传步骤，不代表完整调用总数/),
    ).toBeTruthy();
  });

  it("separates successful receipts from running, failed and redirected tool calls without claiming configured capabilities were used", () => {
    render(
      <ActivityStatsView
        turns={[
          turn({
            process: [
              tool("skill", "consult_skill", "running"),
              tool("mcp", "mcp_fixture", "error"),
              tool("redirect", "read_file", "redirect"),
              tool("read", "read_file", "running"),
              tool("read", "read_file", "success"),
              tool("consult", "consult", "success"),
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText("已回传工具步骤：5")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：1")).toBeTruthy();
    expect(screen.getByText(/MCP 工具名调用：1/)).toBeTruthy();
    expect(screen.getByText("已回传工具成功步骤：2")).toBeTruthy();
    expect(
      screen.getByText(/已配置、已挂载、收到上下文不等于实际调用或成功/),
    ).toBeTruthy();
    expect(
      screen.getByText(/编排工具以团队标记呈现，不计入工具步骤/),
    ).toBeTruthy();
    expect(
      screen.getByText(/consult_skill 仅表示查阅调用，不证明 Skill 已执行/),
    ).toBeTruthy();
  });

  it("does not infer absent capability calls from an unrelated tool receipt while other actors are unobserved", () => {
    render(
      <ActivityStatsView
        turns={[
          {
            ...turn({ process: [tool("read", "read_file")] }),
            historyComplete: false,
          },
        ]}
      />,
    );
    expect(screen.getByText("已回传工具步骤：1")).toBeTruthy();
    expect(screen.getByText("明确 Skill 调用：未回传")).toBeTruthy();
    expect(screen.getByText(/MCP 工具名调用：未回传/)).toBeTruthy();
  });

  it("shows every worker with an unavailable usage receipt instead of silently omitting it", () => {
    render(<ActivityStatsView turns={[turn()]} />);
    expect(screen.getByText("工程师 A：用量未回传（Run 明细）")).toBeTruthy();
    expect(screen.getByText("工程师 B：用量未回传（Run 明细）")).toBeTruthy();
  });

  it("shows the cache ratio bar only when cache hit + miss equals input", () => {
    const { rerender } = render(
      <ActivityStatsView
        turns={[turn({ usage: usageWithCache(120, 30, 20, 100) })]}
      />,
    );
    expect(
      screen.getByRole("img", { name: /输入缓存：命中 20，未命中 100/ }),
    ).toBeTruthy();
    rerender(
      <ActivityStatsView
        turns={[turn({ usage: usageWithCache(120, 30, 20, 90) })]}
      />,
    );
    expect(screen.queryByRole("img", { name: /输入缓存/ })).toBeNull();
    expect(
      screen.getByText("缓存比例未回传或与输入不匹配，不推算。"),
    ).toBeTruthy();
  });

  it("keeps secondary turn metrics behind an explicit more-metrics summary", () => {
    render(
      <ActivityStatsView
        turns={[
          turn({
            usage: usage(120, 30),
            ttftMs: 1800,
            generationMs: 2000,
            rounds: 3,
            durationMs: 45000,
          }),
        ]}
      />,
    );
    expect(screen.getByText("回合概览")).toBeTruthy();
    expect(screen.getByText("Token 用量")).toBeTruthy();
    expect(
      screen.getByText("更多回合指标（首字延迟 / 输出速度 / 轮次）"),
    ).toBeTruthy();
  });

  it("shows the context window header and bar when the model window is known", () => {
    useConversationStore.setState({
      currentConversationId: "c1",
      byId: {
        c1: {
          ...EMPTY_RUNTIME,
          messages: [
            {
              ...message,
              usage: { ...usage(100, 20), last_prompt: 56000 },
            },
          ],
          ceoWindowTokens: 56000,
        },
      },
    });
    mockState.catalog = {
      models: [
        {
          id: "model-x",
          ref: "@platform/model-x",
          origin: "platform",
          display_name: "Model X",
          vendor: "v",
          capabilities: [],
          context_length: 272000,
          available: true,
        },
      ],
    };
    frame({
      t: 1,
      kind: "run_completed",
      runId: "a",
      agentId: "a",
      outputSummary: "ok",
      durationMs: 1,
      role: "captain",
      model: "model-x",
    });
    render(<ActivityStatsView turns={[turn({ captainContext: [] })]} />);
    expect(screen.getByText("已使用 20%")).toBeTruthy();
    expect(screen.getByText("5.6 万 / 27.2 万")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /上下文窗口：已使用 5\.6 万，剩余 21\.6 万；共 27\.2 万/,
      }),
    ).toBeTruthy();
  });

  it("groups context categories into top six plus other", () => {
    const channels = [
      "task",
      "system",
      "tools",
      "history",
      "request",
      "materials",
      "workspace",
      "deliverable",
    ] as const;
    const blocks = channels.map((channel, index) => ({
      channel,
      heading: channel,
      body: "x",
      chars: 100 - index * 10,
      truncated: false,
      source_role: "主管",
      source_run_id: "",
      fidelity: "pass_through" as const,
      files: [],
    }));
    render(<ActivityStatsView turns={[turn({ captainContext: blocks })]} />);
    expect(screen.getByText("其他")).toBeTruthy();
    expect(screen.getByText("其余 2 类")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: /上下文块构成：任务 100 字，系统提示 90 字，工具 80 字，消息 70 字，请求 60 字，材料 50 字，其他 70 字；共 520 字/,
      }),
    ).toBeTruthy();
  });
});
