import type { FsRoot } from "@shared/ipc-contract";
import type {
  LocalCliCapabilities,
  LocalCliCapabilityReport,
  LocalCliEventRecord,
  LocalCliSessionDetail,
  LocalCliSessionMeta,
  LocalCliSessionView,
} from "@shared/local-cli-contract";
import { LOCAL_CLI_INTERACT_FALLBACK } from "@shared/local-cli-contract";
// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalCliPage } from "../LocalCliPage";

const CAPS: LocalCliCapabilities = {
  steer: false,
  interact: false,
  resume: true,
  fork: false,
  rewind: false,
  importHistory: false,
  contextBreakdown: false,
};

const REPORT: LocalCliCapabilityReport = {
  agents: { claude: CAPS, codex: CAPS },
  interaction: { interact: false, fallback: LOCAL_CLI_INTERACT_FALLBACK },
};

const ROOTS: FsRoot[] = [
  {
    id: "root-1",
    name: "demo",
    absPath: "C:\\work\\demo",
    addedAt: "2026-12-19T00:00:00.000Z",
  } as FsRoot,
];

function sessionMeta(
  overrides: Partial<LocalCliSessionMeta> = {},
): LocalCliSessionMeta {
  return {
    id: "s1",
    agent: "claude",
    cwd: "C:\\work\\demo",
    title: "已有会话",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    turnCount: 1,
    lastStatus: "completed",
    ...overrides,
  };
}

function view(meta: LocalCliSessionMeta, running = false): LocalCliSessionView {
  return { session: meta, running, capabilities: CAPS };
}

function event<T extends LocalCliEventRecord["type"]>(
  seq: number,
  sessionId: string,
  turnId: string,
  type: T,
  payload: Extract<LocalCliEventRecord, { type: T }>["payload"],
): LocalCliEventRecord {
  return {
    seq,
    session_id: sessionId,
    turn_id: turnId,
    timestamp: "2026-12-19T00:00:00.000Z",
    type,
    payload,
  } as LocalCliEventRecord;
}

function renderPage(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/local-cli" element={<LocalCliPage />} />
        <Route path="/local-cli/:sessionId" element={<LocalCliPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LocalCliPage", () => {
  it("加载会话详情、展示工具与流式结果，并提示 interact 降级做法", async () => {
    let emit: ((record: LocalCliEventRecord) => void) | null = null;
    const meta = sessionMeta({
      nativeSessionId: "22222222-2222-4222-8222-222222222222",
    });
    const events: LocalCliEventRecord[] = [
      event(1, "s1", "t1", "message_start", {
        message_id: "t1",
        conversation_id: "s1",
        content: "你好",
      }),
      event(2, "s1", "t1", "tool_use_start", {
        tool_call_id: "c1",
        tool_name: "Read",
        arguments: {},
      }),
      event(3, "s1", "t1", "tool_use_end", {
        tool_call_id: "c1",
        tool_name: "Read",
        result: "",
        status: "success",
      }),
      event(4, "s1", "t1", "content_delta", { delta: "回复内容" }),
      event(5, "s1", "t1", "message_end", {
        finish_reason: "end_turn",
        outcome: "ok",
        usage: {
          input_tokens: 5,
          output_tokens: 3,
          reasoning_tokens: 0,
          cache_hit_tokens: 0,
          cache_miss_tokens: 0,
        },
      }),
    ];
    const detail: LocalCliSessionDetail = {
      session: meta,
      running: false,
      capabilities: CAPS,
      events,
    };
    const api = {
      listSessions: vi.fn().mockResolvedValue([view(meta)]),
      createSession: vi.fn(),
      getSession: vi.fn().mockResolvedValue(detail),
      sendTurn: vi.fn().mockResolvedValue({ turnId: "t2" }),
      stopTurn: vi.fn().mockResolvedValue(true),
      capabilities: vi.fn().mockResolvedValue(REPORT),
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        emit = cb;
        return () => {};
      }),
    };
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", {
      listRoots: vi.fn().mockResolvedValue(ROOTS),
      addRoot: vi.fn(),
    });

    renderPage("/local-cli/s1");

    expect(await screen.findByText("回复内容")).toBeTruthy();
    expect(api.getSession).toHaveBeenCalledWith("s1");
    expect(screen.getByTestId("local-cli-interact-fallback").textContent).toBe(
      LOCAL_CLI_INTERACT_FALLBACK,
    );
    expect(screen.getByText("原生会话 22222222…")).toBeTruthy();
    expect(screen.getByText("Read")).toBeTruthy();
    expect(
      within(screen.getByTestId("local-cli-messages")).getByText("已完成"),
    ).toBeTruthy();
    expect(screen.getByText("输入 5 · 输出 3")).toBeTruthy();
    expect(screen.getAllByTestId("local-cli-turn")).toHaveLength(1);
    expect(emit).toBeTypeOf("function");
  });

  it("新建会话时提交 agent、已授权工作区与可选模型并进入新会话", async () => {
    const meta = sessionMeta({
      id: "s2",
      title: "",
      agent: "codex",
      turnCount: 0,
      lastStatus: null,
    });
    const api = {
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi.fn().mockResolvedValue(view(meta)),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
      } satisfies LocalCliSessionDetail),
      sendTurn: vi.fn(),
      stopTurn: vi.fn(),
      capabilities: vi.fn().mockResolvedValue(REPORT),
      onEvent: vi.fn(() => () => {}),
    };
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli");

    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    const agentSelect = await screen.findByLabelText("CLI 类型");
    await waitFor(() => {
      expect((screen.getByLabelText("工作区") as HTMLSelectElement).value).toBe(
        ROOTS[0].absPath,
      );
    });
    fireEvent.change(agentSelect, { target: { value: "codex" } });
    fireEvent.change(screen.getByLabelText("模型（可选）"), {
      target: { value: "  m-1  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));

    await waitFor(() => {
      expect(api.createSession).toHaveBeenCalledWith({
        agent: "codex",
        cwd: "C:\\work\\demo",
        model: "m-1",
      });
    });
    await waitFor(() => expect(api.getSession).toHaveBeenCalledWith("s2"));
    expect(await screen.findByText("Codex")).toBeTruthy();
  });

  it("发送消息流式显示，停止后回到可发送状态，可继续续聊", async () => {
    let emit: ((record: LocalCliEventRecord) => void) | null = null;
    const meta = sessionMeta({ turnCount: 0, lastStatus: null });
    const api = {
      listSessions: vi.fn().mockResolvedValue([view(meta)]),
      createSession: vi.fn(),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
      } satisfies LocalCliSessionDetail),
      sendTurn: vi.fn().mockResolvedValue({ turnId: "t2" }),
      stopTurn: vi.fn().mockResolvedValue(true),
      capabilities: vi.fn().mockResolvedValue(REPORT),
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        emit = cb;
        return () => {};
      }),
    };
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli/s1");
    await screen.findByTestId("local-cli-messages");

    const textarea = screen.getByLabelText("消息");
    fireEvent.change(textarea, { target: { value: "继续分析" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      expect(api.sendTurn).toHaveBeenCalledWith("s1", "继续分析");
    });
    await act(async () => {
      emit?.(
        event(1, "s1", "t2", "message_start", {
          message_id: "t2",
          conversation_id: "s1",
          content: "继续分析",
        }),
      );
    });
    expect(await screen.findByRole("button", { name: "停止" })).toBeTruthy();

    await act(async () => {
      emit?.(event(2, "s1", "t2", "content_delta", { delta: "流式输出" }));
    });
    expect(await screen.findByText("流式输出")).toBeTruthy();
    expect(screen.getByText("生成中…")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() => expect(api.stopTurn).toHaveBeenCalledWith("s1"));
    await act(async () => {
      emit?.(
        event(3, "s1", "t2", "message_end", {
          finish_reason: "cancelled",
          outcome: "partial",
        }),
      );
    });
    expect(await screen.findByRole("button", { name: "发送" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "再来一轮" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => {
      expect(api.sendTurn).toHaveBeenLastCalledWith("s1", "再来一轮");
    });
    await act(async () => {
      emit?.(
        event(4, "s1", "t3", "message_start", {
          message_id: "t3",
          conversation_id: "s1",
          content: "再来一轮",
        }),
      );
    });
    expect(screen.getAllByTestId("local-cli-turn")).toHaveLength(2);
  });

  it("没有本地 CLI 桥接时提示仅桌面端可用", () => {
    vi.stubGlobal("localCliApi", undefined);
    vi.stubGlobal("fsApi", undefined);
    renderPage("/local-cli");
    expect(screen.getByText("本地 CLI 会话仅在桌面端可用")).toBeTruthy();
  });
});
