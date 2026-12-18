import { projectExecution } from "@/stores/execution";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityContextView } from "../ActivityContextView";
// @vitest-environment jsdom
import type { ActivityTurn } from "../activityProjection";

vi.mock("@/components/chat/ReceivedContext", () => ({
  ReceivedContextSection: ({
    blocks,
    process,
  }: {
    blocks: unknown[];
    process?: unknown[];
  }) => (
    <span>
      上下文证据：{blocks.length} · 过程：{process?.length ?? 0}
    </span>
  ),
}));

function turn(overrides: Partial<ActivityTurn> = {}): ActivityTurn {
  return {
    messageId: "message-1",
    message: {
      id: "message-1",
      role: "assistant",
      content: "",
      createdAt: "2026-12-09T00:00:00Z",
      executionId: "execution-1",
      isStreaming: false,
    },
    execution: projectExecution(
      {
        id: "execution-1",
        planType: "multi_agent",
        taskSummary: "检查上下文",
        agents: [
          { id: "captain", role: "主管" },
          { id: "worker-a", role: "工程师 A" },
          { id: "worker-b", role: "工程师 B" },
        ],
        runs: [
          { id: "run-a", agentId: "worker-a", task: "检查文件", dependsOn: [] },
          { id: "run-b", agentId: "worker-b", task: "核查结果", dependsOn: [] },
        ],
      },
      [
        {
          t: 0,
          kind: "run_started",
          runId: "run-a",
          agentId: "worker-a",
          runKind: "agent",
          parentRunId: null,
        },
        {
          t: 1,
          kind: "run_context",
          runId: "run-a",
          blocks: [
            {
              channel: "task",
              heading: "任务",
              body: "检查文件",
              chars: 4,
              truncated: false,
              source_role: "主管",
              source_run_id: "",
              fidelity: "pass_through",
              files: [],
            },
          ],
        },
      ],
      "completed",
    ),
    historyComplete: false,
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("ActivityContextView", () => {
  it("shows actual evidence or an explicit unavailable state for every worker", () => {
    render(<ActivityContextView turns={[turn()]} />);

    expect(screen.getByText("工程师 A")).toBeTruthy();
    expect(screen.getByText("上下文证据：1 · 过程：0")).toBeTruthy();
    expect(screen.getByText("工程师 B")).toBeTruthy();
    expect(screen.getByText("队员上下文未回传")).toBeTruthy();
  });

  it("keeps process evidence visible without treating it as received context", () => {
    const message = turn().message;
    render(
      <ActivityContextView
        turns={[
          turn({
            message: {
              ...message,
              process: [
                {
                  kind: "tool",
                  id: "consult-1",
                  tool_name: "consult",
                  arguments: {},
                  result: "已查阅",
                  status: "success",
                },
              ] as ActivityTurn["message"]["process"],
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText("上下文证据：0 · 过程：1")).toBeTruthy();
    expect(screen.getByText("主管上下文未回传")).toBeTruthy();
  });

  it("keeps partial-history warning visible in the context view", () => {
    render(<ActivityContextView turns={[turn()]} />);

    expect(screen.getByText(/历史事件仍在补齐/)).toBeTruthy();
  });
});
