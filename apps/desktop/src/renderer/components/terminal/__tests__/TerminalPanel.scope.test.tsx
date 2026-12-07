// @vitest-environment jsdom
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { resolveConversationLocalTarget } from "@/services/sidecarRouting";
import { useBackgroundProcessStore } from "@/stores/backgroundProcesses";
import { useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import type { Message } from "@/stores/conversation/types";
import { type ExecutionPlan, useExecutionStore } from "@/stores/execution";
import { useSidePanelStore } from "@/stores/sidePanel";
import { useUserTerminalStore } from "@/stores/userTerminals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPanelBody } from "../TerminalPanel";

vi.mock("@/components/terminal/XtermView", () => ({
  XtermView: ({ output }: { output: string }) => <pre>{output}</pre>,
}));
vi.mock("@/services/sidecarRouting", () => ({
  resolveConversationLocalTarget: vi.fn().mockResolvedValue(null),
}));

function message(id: string, label: string): Message {
  return {
    id,
    role: "assistant",
    content: "",
    createdAt: "2026-01-01T00:00:00Z",
    executionId: null,
    isStreaming: false,
    process: [
      {
        kind: "tool",
        id: `${id}-tool`,
        tool_name: "code_execute",
        arguments: { language: "bash", code: label },
        result: "ok",
        status: "success",
        display: { stdout: `${label} output`, stderr: "", exit_code: 0 },
      },
    ],
  };
}

beforeEach(() => {
  vi.mocked(resolveConversationLocalTarget).mockResolvedValue(null);
  useConversationStore.setState({
    currentConversationId: "other",
    byId: {
      other: {
        ...EMPTY_RUNTIME,
        messages: [message("other-message", "global-command")],
      },
      "task-owner": {
        ...EMPTY_RUNTIME,
        messages: [message("owner-message", "owner-command")],
      },
    },
  });
  useSidePanelStore.setState({ tabs: [], floats: [], open: true });
  useExecutionStore.setState({ byId: {} });
  useBackgroundProcessStore.setState({
    byConversation: Object.fromEntries(
      ["other", "task-owner"].map((id) => [
        id,
        [
          {
            process_id: `${id}-process`,
            conversation_id: id,
            command: `${id} process`,
            status: "exited",
            started_at: "2026-01-01T00:00:00Z",
            output: `${id} process output`,
          },
        ],
      ]),
    ),
    selectedId: null,
    subscribed: true,
  });
  useUserTerminalStore.setState({
    byConversation: Object.fromEntries(
      ["other", "task-owner"].map((id) => [
        id,
        [
          {
            session_id: `${id}-pty`,
            conversation_id: id,
            name: `${id} shell`,
            shell: "bash",
            index: 1,
            status: "exited",
            started_at: "2026-01-01T00:00:00Z",
            output: `${id} shell output`,
          },
        ],
      ]),
    ),
    selectedId: null,
    subscribed: true,
  });
  // Replace IPC hydration, not the real stores/selectors/record derivation.
  vi.spyOn(
    useBackgroundProcessStore.getState(),
    "hydrateConversation",
  ).mockResolvedValue();
  vi.spyOn(
    useUserTerminalStore.getState(),
    "hydrateConversation",
  ).mockResolvedValue();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderPane(owner: string | null) {
  await act(async () => {
    render(
      <ChatPaneProvider id={owner}>
        <TerminalPanelBody />
      </ChatPaneProvider>,
    );
  });
}

describe("TerminalPanel owner", () => {
  it("hides a completed local target while another pane target is resolving", async () => {
    let resolveNext!: (
      target: { rootId: string; subpath: string } | null,
    ) => void;
    vi.mocked(resolveConversationLocalTarget)
      .mockResolvedValueOnce({ rootId: "root-a", subpath: "repo-a" })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveNext = resolve;
        }),
      );
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <ChatPaneProvider id="task-owner">
          <TerminalPanelBody />
        </ChatPaneProvider>,
      );
    });
    expect(screen.queryByRole("button", { name: "新开终端" })).not.toBeNull();
    view.rerender(
      <ChatPaneProvider id="other">
        <TerminalPanelBody />
      </ChatPaneProvider>,
    );
    expect(screen.queryByRole("button", { name: "新开终端" })).toBeNull();
    await act(async () => {
      resolveNext({ rootId: "root-b", subpath: "repo-b" });
    });
    expect(screen.queryByRole("button", { name: "新开终端" })).not.toBeNull();
  });

  it("shows only the owning pane's records, processes and shells", async () => {
    await renderPane("task-owner");
    expect(screen.queryByTitle("bash · owner-command")).not.toBeNull();
    expect(screen.queryByText("task-owner process")).not.toBeNull();
    expect(screen.queryByText("task-owner shell")).not.toBeNull();
    expect(screen.queryByTitle("bash · global-command")).toBeNull();
    expect(screen.queryByText("other process")).toBeNull();
    expect(screen.queryByText("other shell")).toBeNull();
  });

  it("does not expose global activity in an explicitly empty pane", async () => {
    await renderPane(null);
    expect(screen.queryByText("暂无终端活动")).not.toBeNull();
    expect(screen.queryByTitle("bash · global-command")).toBeNull();
    expect(screen.queryByText("other process")).toBeNull();
    expect(screen.queryByText("other shell")).toBeNull();
  });

  it("opens a worker record with its explicit owner, not a cached message lookup", async () => {
    const shared: Message = { ...message("shared-message", ""), process: [] };
    // A stale cached copy may still exist under another owner; explicit pane wins.
    useConversationStore.setState({
      byId: {
        other: { ...EMPTY_RUNTIME, messages: [shared] },
        "task-owner": { ...EMPTY_RUNTIME, messages: [shared] },
      },
    });
    const plan: ExecutionPlan = {
      id: "exec-record",
      planType: "multi_agent",
      taskSummary: "record",
      agents: [{ id: "worker", role: "研究员" }],
      runs: [
        { id: "run-worker", agentId: "worker", task: "run", dependsOn: [] },
      ],
    };
    const exec = useExecutionStore.getState();
    exec.startExecution(plan, shared.id);
    exec.recordFrames(
      [
        {
          t: 1,
          kind: "run_started",
          runId: "run-worker",
          agentId: "worker",
          parentRunId: null,
          runKind: "agent",
          continuesRunId: null,
        },
        {
          t: 2,
          kind: "tool_use_start",
          toolCallId: "worker-tool",
          toolName: "code_execute",
          arguments: { language: "bash", code: "worker-command" },
          runId: "run-worker",
        },
        {
          t: 3,
          kind: "tool_use_end",
          toolCallId: "worker-tool",
          result: "ok",
          status: "success",
          display: { stdout: "worker-output", exit_code: 0 },
        },
      ],
      shared.id,
    );
    await renderPane("task-owner");
    fireEvent.click(screen.getByRole("button", { name: "跳到 run 详情" }));
    expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
      kind: "run",
      messageId: shared.id,
      runId: "run-worker",
      conversationId: "task-owner",
    });
  });
});
