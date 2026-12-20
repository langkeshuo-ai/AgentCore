import { LOCAL_CLI_PANE_STORAGE_KEY } from "@/lib/localCliPanes";
import { uiRemove } from "@/lib/uiStorage";
import type { FsRoot } from "@shared/ipc-contract";
import type {
  LocalCliCapabilities,
  LocalCliCapabilityReport,
  LocalCliEventRecord,
  LocalCliQueueEntry,
  LocalCliQueueSnapshot,
  LocalCliSessionDetail,
  LocalCliSessionMeta,
  LocalCliSessionView,
} from "@shared/local-cli-contract";
import type { LocalCliApi } from "@shared/local-cli-contract";
import {
  LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
  LOCAL_CLI_INTERACT_FALLBACK,
  LOCAL_CLI_REWIND_NOTE,
  LOCAL_CLI_STEER_FALLBACK,
  type LocalCliMagpieCatalog,
  type LocalCliMagpieModel,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
} from "@shared/local-cli-contract";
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
  steering: { supported: false, fallback: LOCAL_CLI_STEER_FALLBACK },
  forking: {
    supported: true,
    nativeByAgent: { claude: true, codex: true },
    fallback: LOCAL_CLI_FORK_RECONSTRUCTED_NOTE,
  },
  rewinding: {
    conversation: true,
    code: true,
    note: LOCAL_CLI_REWIND_NOTE,
  },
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
  return { session: meta, running, queuedCount: 0, capabilities: CAPS };
}

function queueEntry(
  overrides: Partial<LocalCliQueueEntry> = {},
): LocalCliQueueEntry {
  return {
    id: "q1",
    sessionId: "s1",
    prompt: "排队消息",
    status: "queued",
    turnId: "t9",
    enqueuedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

const MAGPIE_MODELS: LocalCliMagpieModel[] = [
  {
    id: "test/claude-model",
    displayName: "Claude Test",
    vendor: "test",
    contextLength: 1_000_000,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, reasoning: true, vision: false },
    reasoningLevels: ["low", "medium", "high", "max"],
    nativeEndpoints: ["/v1/chat/completions"],
    pricing: null,
  },
  {
    id: "test/codex-model",
    displayName: "Codex Test",
    vendor: "test",
    contextLength: 128_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, reasoning: true, vision: false },
    reasoningLevels: ["low", "high", "max", "ultra"],
    nativeEndpoints: ["/v1/chat/completions"],
    pricing: {
      prompt: "0.1",
      completion: "0.2",
      inputCacheRead: null,
      inputCacheWrite: null,
    },
  },
];

const MAGPIE_READY: LocalCliMagpieCatalog = {
  status: {
    origin: "http://127.0.0.1:3425",
    state: "ready",
    version: "0.1.6651",
    message: MAGPIE_MESSAGES.ready,
  },
  models: MAGPIE_MODELS,
};

const MAGPIE_OFFLINE: LocalCliMagpieCatalog = {
  status: {
    origin: null,
    state: "unavailable",
    version: null,
    message: MAGPIE_MESSAGES.unavailable,
  },
  models: [],
};

const MAGPIE_EMPTY: LocalCliMagpieCatalog = {
  status: {
    origin: "http://127.0.0.1:3425",
    state: "empty_catalog",
    version: "0.1.6651",
    message: MAGPIE_MESSAGES.empty_catalog,
  },
  models: [],
};

function makeApi(overrides: Partial<LocalCliApi> = {}): LocalCliApi {
  return {
    magpieStatus: vi.fn().mockResolvedValue(MAGPIE_READY.status),
    listModels: vi.fn().mockResolvedValue(MAGPIE_READY),
    refreshMagpie: vi.fn().mockResolvedValue(MAGPIE_READY),
    getSettings: vi.fn().mockResolvedValue({ maxRunning: 4 }),
    updateSettings: vi.fn((input) => Promise.resolve(input)),
    listSessions: vi.fn().mockResolvedValue([]),
    createSession: vi.fn(),
    getSession: vi.fn(),
    sendTurn: vi.fn().mockResolvedValue({
      turnId: "t2",
      queueId: "q2",
      queued: false,
    }),
    stopTurn: vi.fn().mockResolvedValue(true),
    cancelQueued: vi.fn().mockResolvedValue(null),
    pauseQueue: vi
      .fn()
      .mockResolvedValue({ sessionId: "s1", entries: [], paused: true }),
    resumeQueue: vi
      .fn()
      .mockResolvedValue({ sessionId: "s1", entries: [], paused: false }),
    forkSession: vi.fn(),
    rerunTurn: vi.fn(),
    rewindSession: vi.fn(),
    deleteSession: vi.fn(),
    deleteWorktree: vi.fn(),
    capabilities: vi.fn().mockResolvedValue(REPORT),
    onEvent: vi.fn(() => () => {}),
    onQueue: vi.fn(() => () => {}),
    ...overrides,
  };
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
  uiRemove(LOCAL_CLI_PANE_STORAGE_KEY);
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
      queue: [],
    };
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(meta)]),
      getSession: vi.fn().mockResolvedValue(detail),
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        emit = cb;
        return () => {};
      }),
    });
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
    expect(screen.getByTestId("local-cli-steer-fallback").textContent).toBe(
      LOCAL_CLI_STEER_FALLBACK,
    );
    expect(screen.getByText("原生会话 22222222…")).toBeTruthy();
    expect(screen.getByText("Read")).toBeTruthy();
    expect(
      within(screen.getByTestId("local-cli-messages")).getByText("已完成"),
    ).toBeTruthy();
    expect(screen.getByText("输入 5 · 输出 3")).toBeTruthy();
    expect(screen.getAllByTestId("local-cli-turn")).toHaveLength(1);
    expect(emit).toBeTypeOf("function");
  }, 20000);

  it("新建会话时提交 agent、已授权工作区与目录选择的模型并进入新会话", async () => {
    const meta = sessionMeta({
      id: "s2",
      title: "",
      agent: "codex",
      turnCount: 0,
      lastStatus: null,
    });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi.fn().mockResolvedValue(view(meta)),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      } satisfies LocalCliSessionDetail),
    });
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
    await waitFor(() =>
      expect(
        (screen.getByTestId("local-cli-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    fireEvent.change(agentSelect, { target: { value: "codex" } });
    fireEvent.change(screen.getByTestId("local-cli-model"), {
      target: { value: "test/codex-model" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));

    await waitFor(() => {
      expect(api.createSession).toHaveBeenCalledWith({
        agent: "codex",
        cwd: "C:\\work\\demo",
        model: "test/codex-model",
      });
    });
    await waitFor(() => expect(api.getSession).toHaveBeenCalledWith("s2"));
    expect(await screen.findByText("Codex")).toBeTruthy();
  }, 20000);

  it("发送消息流式显示，停止后回到可发送状态，可继续续聊", async () => {
    let emit: ((record: LocalCliEventRecord) => void) | null = null;
    const meta = sessionMeta({ turnCount: 0, lastStatus: null });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(meta)]),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      } satisfies LocalCliSessionDetail),
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        emit = cb;
        return () => {};
      }),
    });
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
  }, 20000);

  it("多窗格并排显示、独立流式状态、聚焦切换、关闭窗格并持久化布局", async () => {
    const meta1 = sessionMeta({ id: "s1", title: "会话一", agent: "claude" });
    const meta2 = sessionMeta({ id: "s2", title: "会话二", agent: "codex" });
    const detailMap: Record<string, LocalCliSessionDetail> = {
      s1: {
        session: meta1,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      },
      s2: {
        session: meta2,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      },
    };
    const eventCbs: Array<(record: LocalCliEventRecord) => void> = [];
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(meta1), view(meta2)]),
      getSession: vi.fn((id: string) => Promise.resolve(detailMap[id])),
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        eventCbs.push(cb);
        return () => {};
      }),
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    const firstRender = renderPage("/local-cli/s1");
    await waitFor(() => {
      expect(screen.getByTestId("local-cli-pane").dataset.sessionId).toBe("s1");
    });
    expect(screen.getAllByTestId("local-cli-pane")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "添加窗格" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("local-cli-pane")).toHaveLength(2);
    });
    expect(screen.getByTestId("local-cli-pane-grid").dataset.paneCount).toBe(
      "2",
    );
    const emptySelect = await screen.findByLabelText("选择会话");
    fireEvent.change(emptySelect, { target: { value: "s2" } });
    await waitFor(() => {
      expect(
        screen
          .getAllByTestId("local-cli-pane")
          .some((node) => node.dataset.sessionId === "s2"),
      ).toBe(true);
    });

    const panes = screen.getAllByTestId("local-cli-pane");
    const pane1 = panes.find((node) => node.dataset.sessionId === "s1");
    const pane2 = panes.find((node) => node.dataset.sessionId === "s2");
    expect(pane1).toBeTruthy();
    expect(pane2).toBeTruthy();

    await act(async () => {
      for (const cb of eventCbs) {
        cb(
          event(1, "s1", "t1", "message_start", {
            message_id: "t1",
            conversation_id: "s1",
            content: "只问会话一",
          }),
        );
        cb(event(2, "s1", "t1", "content_delta", { delta: "窗格一流式" }));
      }
    });
    const scopedPane1 = within(pane1 as HTMLElement);
    const scopedPane2 = within(pane2 as HTMLElement);
    expect(await scopedPane1.findByText("窗格一流式")).toBeTruthy();
    expect(scopedPane1.getByRole("button", { name: "停止" })).toBeTruthy();
    expect(scopedPane2.queryByText("窗格一流式")).toBeNull();
    expect(scopedPane2.queryByRole("button", { name: "停止" })).toBeNull();

    // pane2 当前聚焦；聚焦 pane1 后切换 URL/layout。
    expect((pane2 as HTMLElement).dataset.focused).toBe("true");
    fireEvent.click(scopedPane1.getByRole("button", { name: "聚焦" }));
    await waitFor(() => {
      const refreshed = screen
        .getAllByTestId("local-cli-pane")
        .find((node) => node.dataset.sessionId === "s1");
      expect(refreshed?.dataset.focused).toBe("true");
    });

    // 重新聚焦 pane2 并关闭 pane1，留下单窗格。
    const pane2Now = screen
      .getAllByTestId("local-cli-pane")
      .find((node) => node.dataset.sessionId === "s2") as HTMLElement;
    fireEvent.click(within(pane2Now).getByRole("button", { name: "聚焦" }));
    await waitFor(() => {
      const refreshed = screen
        .getAllByTestId("local-cli-pane")
        .find((node) => node.dataset.sessionId === "s2");
      expect(refreshed?.dataset.focused).toBe("true");
    });
    const pane1Now = screen
      .getAllByTestId("local-cli-pane")
      .find((node) => node.dataset.sessionId === "s1") as HTMLElement;
    fireEvent.click(within(pane1Now).getByRole("button", { name: "关闭窗格" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("local-cli-pane")).toHaveLength(1);
    });
    expect(
      (screen.getByTestId("local-cli-pane") as HTMLElement).dataset.sessionId,
    ).toBe("s2");

    // 再开一个窗格放回 s1，重开页面后恢复两个窗格。
    fireEvent.click(screen.getByRole("button", { name: "添加窗格" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("local-cli-pane")).toHaveLength(2);
    });
    const selectAgain = await screen.findByLabelText("选择会话");
    fireEvent.change(selectAgain, { target: { value: "s1" } });
    await waitFor(() => {
      expect(screen.getByTestId("local-cli-pane-grid").dataset.paneCount).toBe(
        "2",
      );
    });
    firstRender.unmount();

    renderPage("/local-cli");
    await waitFor(() => {
      expect(screen.getAllByTestId("local-cli-pane")).toHaveLength(2);
    });
    const restored = screen
      .getAllByTestId("local-cli-pane")
      .map((node) => node.dataset.sessionId);
    expect(restored.sort()).toEqual(["s1", "s2"]);
  }, 20000);

  it("运行中消息进入队列，可召回放回输入框并取消排队", async () => {
    const meta = sessionMeta({ turnCount: 0, lastStatus: null });
    let emit: ((record: LocalCliEventRecord) => void) | null = null;
    let emitQueue: ((snapshot: LocalCliQueueSnapshot) => void) | null = null;
    const cancelQueued = vi.fn(async (sessionId: string, queueId: string) => {
      if (sessionId !== "s1") return null;
      if (queueId === "q2")
        return queueEntry({
          id: "q2",
          prompt: "被召回",
          status: "cancelled",
          finishedAt: "2026-12-20T00:00:01.000Z",
        });
      if (queueId === "q3")
        return queueEntry({
          id: "q3",
          prompt: "被取消",
          status: "cancelled",
          finishedAt: "2026-12-20T00:00:01.000Z",
        });
      return null;
    });
    const sendTurn = vi
      .fn()
      .mockResolvedValueOnce({ turnId: "t2", queueId: "q1", queued: false })
      .mockResolvedValueOnce({ turnId: "t3", queueId: "q2", queued: true });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(meta)]),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      } satisfies LocalCliSessionDetail),
      sendTurn,
      cancelQueued,
      onEvent: vi.fn((cb: (record: LocalCliEventRecord) => void) => {
        emit = cb;
        return () => {};
      }),
      onQueue: vi.fn((cb: (snapshot: LocalCliQueueSnapshot) => void) => {
        emitQueue = cb;
        return () => {};
      }),
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli/s1");
    await screen.findByTestId("local-cli-messages");

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "第一问" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledWith("s1", "第一问"));
    await act(async () => {
      emit?.(
        event(1, "s1", "t2", "message_start", {
          message_id: "t2",
          conversation_id: "s1",
          content: "第一问",
        }),
      );
    });
    await screen.findByRole("button", { name: "停止" });

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "运行中追加" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() =>
      expect(sendTurn).toHaveBeenLastCalledWith("s1", "运行中追加"),
    );
    expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe(
      "",
    );

    await act(async () => {
      emitQueue?.({
        sessionId: "s1",
        entries: [
          queueEntry({
            id: "q1",
            prompt: "第一问",
            status: "sending",
            turnId: "t2",
          }),
          queueEntry({ id: "q2", prompt: "被召回", status: "queued" }),
          queueEntry({ id: "q3", prompt: "被取消", status: "queued" }),
        ],
      });
    });
    const queue = await screen.findByTestId("local-cli-queue");
    expect(within(queue).getByText("发送中")).toBeTruthy();
    expect(within(queue).getAllByText("排队中")).toHaveLength(2);
    const entries = within(queue).getAllByTestId("local-cli-queue-entry");
    expect(entries).toHaveLength(3);
    expect(
      within(entries[0]).queryByRole("button", { name: "召回" }),
    ).toBeNull();

    fireEvent.click(within(entries[1]).getByRole("button", { name: "召回" }));
    await waitFor(() => expect(cancelQueued).toHaveBeenCalledWith("s1", "q2"));
    await waitFor(() =>
      expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe(
        "被召回",
      ),
    );
    await waitFor(() => expect(entries[1].dataset.status).toBe("cancelled"));

    fireEvent.click(
      within(entries[2]).getByRole("button", { name: "取消排队" }),
    );
    await waitFor(() => expect(cancelQueued).toHaveBeenCalledWith("s1", "q3"));
    await waitFor(() => expect(entries[2].dataset.status).toBe("cancelled"));
    expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe(
      "被召回",
    );
  }, 20000);

  it("队列暂停后可恢复，运行中可插队发送", async () => {
    const meta = sessionMeta();
    const entry = queueEntry({ id: "q1", prompt: "排队消息" });
    const pauseQueue = vi.fn(async () => ({
      sessionId: "s1",
      entries: [entry],
      paused: true,
      pauseReason: "队列已暂停，恢复后继续发送剩余消息。",
    }));
    const resumeQueue = vi.fn(async () => ({
      sessionId: "s1",
      entries: [entry],
      paused: false,
    }));
    const sendTurn = vi
      .fn()
      .mockResolvedValue({ turnId: "t2", queueId: "q2", queued: true });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(meta, true)]),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: true,
        capabilities: CAPS,
        events: [],
        queue: [entry],
        queuePaused: true,
        queuePauseReason: "队列已暂停，恢复后继续发送剩余消息。",
      } satisfies LocalCliSessionDetail),
      sendTurn,
      pauseQueue,
      resumeQueue,
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli/s1");
    const queue = await screen.findByTestId("local-cli-queue");
    expect(within(queue).getByText("已暂停")).toBeTruthy();
    expect(
      within(queue).getByText("队列已暂停，恢复后继续发送剩余消息。"),
    ).toBeTruthy();
    fireEvent.click(within(queue).getByRole("button", { name: "恢复队列" }));
    await waitFor(() => expect(resumeQueue).toHaveBeenCalledWith("s1"));
    const pauseButton = await within(queue).findByRole("button", {
      name: "暂停队列",
    });
    fireEvent.click(pauseButton);
    await waitFor(() => expect(pauseQueue).toHaveBeenCalledWith("s1"));

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "插队指令" },
    });
    fireEvent.click(screen.getByRole("button", { name: "插队" }));
    await waitFor(() =>
      expect(sendTurn).toHaveBeenCalledWith("s1", "插队指令", "jump"),
    );
  }, 20000);

  it("新建会话可勾选在独立 worktree 中运行并提交分支选项", async () => {
    const meta = sessionMeta({
      id: "s3",
      title: "",
      turnCount: 0,
      lastStatus: null,
    });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi.fn().mockResolvedValue(view(meta)),
      getSession: vi.fn().mockResolvedValue({
        session: meta,
        running: false,
        capabilities: CAPS,
        events: [],
        queue: [],
      } satisfies LocalCliSessionDetail),
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() => {
      expect((screen.getByLabelText("工作区") as HTMLSelectElement).value).toBe(
        ROOTS[0].absPath,
      );
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("local-cli-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    fireEvent.change(screen.getByTestId("local-cli-model"), {
      target: { value: "test/claude-model" },
    });
    fireEvent.click(screen.getByLabelText("在独立 worktree 中运行"));
    fireEvent.change(screen.getByLabelText("worktree 分支（可选）"), {
      target: { value: "wt-branch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));
    await waitFor(() => {
      expect(api.createSession).toHaveBeenCalledWith({
        agent: "claude",
        cwd: "C:\\work\\demo",
        model: "test/claude-model",
        worktree: { enabled: true, branch: "wt-branch" },
      });
    });
  }, 20000);

  it("轮次提供分叉/重跑/回退，worktree 可查看并删除，删除会话可选同时删 worktree", async () => {
    const wtMeta = sessionMeta({
      id: "s1",
      title: "带 worktree",
      nativeSessionId: "22222222-2222-4222-8222-222222222222",
      worktree: {
        path: "C:\\wt\\s1",
        branch: "local-cli/s1",
        baseCwd: "C:\\work\\demo",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
      snapshots: [
        { turnId: "t1", commit: "aaaa", createdAt: "2026-12-20T00:00:01.000Z" },
        { turnId: "t2", commit: "bbbb", createdAt: "2026-12-20T00:00:02.000Z" },
      ],
    });
    const events: LocalCliEventRecord[] = [
      event(1, "s1", "t1", "message_start", {
        message_id: "t1",
        conversation_id: "s1",
        content: "第一问",
      }),
      event(2, "s1", "t1", "content_delta", { delta: "第一答" }),
      event(3, "s1", "t1", "message_end", {
        finish_reason: "end_turn",
        outcome: "ok",
      }),
      event(4, "s1", "t2", "message_start", {
        message_id: "t2",
        conversation_id: "s1",
        content: "第二问",
      }),
      event(5, "s1", "t2", "content_delta", { delta: "第二答" }),
      event(6, "s1", "t2", "message_end", {
        finish_reason: "end_turn",
        outcome: "ok",
      }),
    ];
    const forkMeta = sessionMeta({
      id: "s2",
      title: "带 worktree",
      parentSessionId: "s1",
      forkedFromTurnId: "t1",
      forkMode: "reconstructed",
    });
    const rerunMeta = sessionMeta({
      id: "s3",
      title: "带 worktree",
      rerunOfTurnId: "t1",
    });
    const detailFor = (meta: LocalCliSessionMeta): LocalCliSessionDetail => ({
      session: meta,
      running: false,
      capabilities: CAPS,
      events: meta.id === "s1" ? events : [],
      queue: [],
    });
    const detailMap: Record<string, LocalCliSessionDetail> = {
      s1: detailFor(wtMeta),
      s2: detailFor(forkMeta),
      s3: detailFor(rerunMeta),
    };
    const forkSession = vi.fn().mockResolvedValue({
      session: view(forkMeta),
      mode: "reconstructed",
      note: "降级",
    });
    const rerunTurn = vi.fn().mockResolvedValue({
      session: view(rerunMeta),
      turnId: "t9",
      queueId: "q9",
      queued: false,
      sourceTurnId: "t1",
      note: "已重跑",
    });
    const rewindSession = vi.fn().mockResolvedValue({
      session: view(wtMeta),
      scope: "conversation",
      conversationRewound: true,
      codeRewound: false,
      removedTurns: 1,
      note: "已截断原会话本地记录",
    });
    const deleteWorktree = vi.fn().mockResolvedValue({
      sessionId: "s1",
      removedPath: "C:\\wt\\s1",
      branch: "local-cli/s1",
      cwd: "C:\\work\\demo",
      note: "已删除 worktree",
    });
    const deleteSession = vi.fn().mockResolvedValue({
      sessionId: "s1",
      worktreeRemoved: true,
      worktreePath: "C:\\wt\\s1",
      note: "已删除",
    });
    const api = makeApi({
      listSessions: vi.fn().mockResolvedValue([view(wtMeta)]),
      getSession: vi.fn((id: string) => Promise.resolve(detailMap[id])),
      forkSession,
      rerunTurn,
      rewindSession,
      deleteWorktree,
      deleteSession,
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });

    renderPage("/local-cli/s1");
    expect(await screen.findByTestId("local-cli-worktree")).toBeTruthy();
    expect(screen.getByTestId("local-cli-worktree").textContent).toContain(
      "local-cli/s1",
    );
    expect(screen.getByTestId("local-cli-worktree-path").textContent).toContain(
      "C:\\wt\\s1",
    );

    const turns = screen.getAllByTestId("local-cli-turn");
    expect(turns).toHaveLength(2);
    const firstTurn = within(turns[0]);
    expect(
      (firstTurn.getByTestId("local-cli-fork-turn") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (firstTurn.getByTestId("local-cli-rerun-turn") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (firstTurn.getByTestId("local-cli-rewind-turn") as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // 回退：支持仅对话 / 仅代码 / 两者。
    fireEvent.click(firstTurn.getByTestId("local-cli-rewind-turn"));
    expect(
      (
        firstTurn.getByTestId(
          "local-cli-rewind-conversation",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (firstTurn.getByTestId("local-cli-rewind-code") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (firstTurn.getByTestId("local-cli-rewind-both") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    fireEvent.click(firstTurn.getByTestId("local-cli-rewind-conversation"));
    await waitFor(() =>
      expect(rewindSession).toHaveBeenCalledWith("s1", "t1", "conversation"),
    );
    expect(
      (await screen.findByTestId("local-cli-notice")).textContent,
    ).toContain("已截断原会话本地记录");

    // 分叉切到新会话。
    fireEvent.click(firstTurn.getByTestId("local-cli-fork-turn"));
    await waitFor(() => expect(forkSession).toHaveBeenCalledWith("s1", "t1"));
    await waitFor(() =>
      expect(screen.getByTestId("local-cli-pane").dataset.sessionId).toBe("s2"),
    );

    // 回到 s1 重跑。
    fireEvent.change(screen.getByLabelText("切换会话"), {
      target: { value: "s1" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("local-cli-pane").dataset.sessionId).toBe("s1"),
    );
    await screen.findAllByTestId("local-cli-turn");
    const firstTurnAgain = within(screen.getAllByTestId("local-cli-turn")[0]);
    fireEvent.click(firstTurnAgain.getByTestId("local-cli-rerun-turn"));
    await waitFor(() => expect(rerunTurn).toHaveBeenCalledWith("s1", "t1"));
    await waitFor(() =>
      expect(screen.getByTestId("local-cli-pane").dataset.sessionId).toBe("s3"),
    );

    // 回到 s1 删除 worktree 与删除会话。
    fireEvent.change(screen.getByLabelText("切换会话"), {
      target: { value: "s1" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("local-cli-pane").dataset.sessionId).toBe("s1"),
    );
    await screen.findByTestId("local-cli-worktree");
    fireEvent.click(screen.getByRole("button", { name: "删除 worktree" }));
    await waitFor(() => expect(deleteWorktree).toHaveBeenCalledWith("s1"));
    fireEvent.click(screen.getByRole("button", { name: "删除会话" }));
    fireEvent.click(screen.getByLabelText("同时删除 worktree"));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() =>
      expect(deleteSession).toHaveBeenCalledWith("s1", {
        deleteWorktree: true,
      }),
    );
  }, 20000);

  it("连接状态卡片展示版本、模型数与文案，离线或空目录禁止创建", async () => {
    const offlineApi = makeApi({
      listModels: vi.fn().mockResolvedValue(MAGPIE_OFFLINE),
      magpieStatus: vi.fn().mockResolvedValue(MAGPIE_OFFLINE.status),
    });
    vi.stubGlobal("localCliApi", offlineApi);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("magpie-status-card").getAttribute("data-state"),
      ).toBe("unavailable"),
    );
    expect(screen.getByTestId("magpie-version").textContent).toContain("未知");
    expect(screen.getByTestId("magpie-model-count").textContent).toContain("0");
    expect(screen.getByTestId("magpie-status-message").textContent).toBe(
      MAGPIE_MESSAGES.unavailable,
    );
    const offlineButton = screen.getByRole("button", {
      name: "创建会话",
    }) as HTMLButtonElement;
    expect(offlineButton.disabled).toBe(true);
    expect(offlineApi.createSession).not.toHaveBeenCalled();
    cleanup();

    const emptyApi = makeApi({
      listModels: vi.fn().mockResolvedValue(MAGPIE_EMPTY),
      magpieStatus: vi.fn().mockResolvedValue(MAGPIE_EMPTY.status),
    });
    vi.stubGlobal("localCliApi", emptyApi);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("magpie-status-card").getAttribute("data-state"),
      ).toBe("empty_catalog"),
    );
    expect(screen.getByTestId("magpie-status-message").textContent).toBe(
      MAGPIE_MESSAGES.empty_catalog,
    );
    expect(screen.getByTestId("magpie-version").textContent).toContain(
      "0.1.6651",
    );
    expect(
      (screen.getByRole("button", { name: "创建会话" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  }, 20000);

  it("模型目录选项带显示名/vendor/上下文/价格，未选模型提交给出明确提示且支持刷新", async () => {
    const api = makeApi({
      refreshMagpie: vi.fn().mockResolvedValue(MAGPIE_READY),
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() =>
      expect(
        (screen.getByTestId("local-cli-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    const select = screen.getByTestId("local-cli-model") as HTMLSelectElement;
    const labels = [...select.options].map((option) => option.textContent);
    expect(
      labels.some(
        (label) =>
          label?.includes("Claude Test") &&
          label.includes("test") &&
          label.includes("1M 上下文") &&
          label.includes("免费"),
      ),
    ).toBe(true);
    expect(
      labels.some(
        (label) =>
          label?.includes("Codex Test") &&
          label.includes("128K 上下文") &&
          label.includes("付费"),
      ),
    ).toBe(true);
    expect(screen.getByTestId("magpie-version").textContent).toContain(
      "0.1.6651",
    );
    expect(screen.getByTestId("magpie-model-count").textContent).toContain("2");

    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      MAGPIE_MODEL_MESSAGES.required,
    );
    expect(api.createSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("magpie-refresh"));
    await waitFor(() => expect(api.refreshMagpie).toHaveBeenCalledTimes(1));
    fireEvent.change(select, { target: { value: "test/claude-model" } });
    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith({
        agent: "claude",
        cwd: "C:\\work\\demo",
        model: "test/claude-model",
      }),
    );
  }, 20000);

  it("已选模型从目录消失后保留旧选择并明确报错，不自动替换", async () => {
    const withoutCodex: LocalCliMagpieCatalog = {
      ...MAGPIE_READY,
      models: MAGPIE_MODELS.filter((row) => row.id !== "test/codex-model"),
    };
    const api = makeApi({
      refreshMagpie: vi.fn().mockResolvedValue(withoutCodex),
    });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() =>
      expect(
        (screen.getByTestId("local-cli-model") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    const select = screen.getByTestId("local-cli-model") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "test/codex-model" } });
    fireEvent.click(screen.getByTestId("magpie-refresh"));
    await screen.findByTestId("local-cli-model-stale");
    expect(select.value).toBe("test/codex-model");
    expect(
      [...select.options].some(
        (option) =>
          option.value === "test/codex-model" &&
          option.textContent?.includes("不在当前目录"),
      ),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "创建会话" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      MAGPIE_MODEL_MESSAGES.missing,
    );
    expect(api.createSession).not.toHaveBeenCalled();
  }, 20000);

  it("设置页读取并保存全局并发上限，非法值给出提示", async () => {
    const updateSettings = vi.fn((input: { maxRunning: number }) =>
      Promise.resolve(input),
    );
    const api = makeApi({ updateSettings });
    vi.stubGlobal("localCliApi", api);
    vi.stubGlobal("fsApi", { listRoots: vi.fn().mockResolvedValue(ROOTS) });
    renderPage("/local-cli");
    await screen.findByText("还没有本地 CLI 会话，点击「新建会话」开始。");
    fireEvent.click(screen.getByTestId("local-cli-tab-settings"));
    await screen.findByTestId("local-cli-settings-panel");
    const input = screen.getByTestId(
      "local-cli-max-running",
    ) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("4"));
    expect(api.getSettings).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("local-cli-save-settings"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "不小于 1 的整数",
    );
    expect(updateSettings).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "6" } });
    fireEvent.click(screen.getByTestId("local-cli-save-settings"));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ maxRunning: 6 }),
    );
    expect(
      (await screen.findByTestId("local-cli-settings-notice")).textContent,
    ).toContain("6");
    expect(input.value).toBe("6");
  }, 20000);

  it("没有本地 CLI 桥接时提示仅桌面端可用", () => {
    vi.stubGlobal("localCliApi", undefined);
    vi.stubGlobal("fsApi", undefined);
    renderPage("/local-cli");
    expect(screen.getByText("本地 CLI 会话仅在桌面端可用")).toBeTruthy();
  }, 20000);
});
