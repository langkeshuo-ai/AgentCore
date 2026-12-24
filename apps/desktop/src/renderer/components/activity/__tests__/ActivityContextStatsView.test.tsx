// @vitest-environment jsdom
import { projectExecution } from "@/stores/execution";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityContextStatsView } from "../ActivityContextStatsView";
import type { ActivityTurn } from "../activityProjection";

vi.mock("@/components/chat/ReceivedContext", () => ({
  ReceivedContextSection: () => <span>上下文证据</span>,
}));

vi.mock("@/hooks/useModels", () => ({
  useModels: () => ({ data: undefined }),
}));
vi.mock("@/hooks/useLlmModelProfiles", () => ({
  useLlmModelProfiles: () => ({ data: undefined }),
}));
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [],
  getConversations: () => [],
}));

function turn(): ActivityTurn {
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
        taskSummary: "合并视图",
        agents: [
          { id: "captain", role: "主管" },
          { id: "worker-a", role: "工程师 A" },
        ],
        runs: [
          { id: "run-a", agentId: "worker-a", task: "检查文件", dependsOn: [] },
        ],
      },
      [],
      "completed",
    ),
    historyComplete: true,
  };
}

afterEach(cleanup);

describe("ActivityContextStatsView", () => {
  it("renders one shared empty state for empty history", () => {
    render(<ActivityContextStatsView turns={[]} />);
    expect(screen.getAllByText("此会话还没有已记录的编排活动。")).toHaveLength(
      1,
    );
  });

  it("renders the stats destination with context summary", () => {
    render(<ActivityContextStatsView turns={[turn()]} />);
    expect(screen.getByText("会话")).toBeTruthy();
    expect(screen.getByText("上下文")).toBeTruthy();
    expect(screen.getByText("上下文未回传")).toBeTruthy();
    expect(screen.getByText("Token 用量未回传")).toBeTruthy();
    expect(screen.getByText("已回传工具步骤：未回传")).toBeTruthy();
  });
});
